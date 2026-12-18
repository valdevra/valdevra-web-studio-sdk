import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DependencyError,
  IntegrationError,
  LifecycleError,
  OperationalError,
  ValidationError,
} from '@valdevra/core';
import { AuthorizationEngine, AuthorizationError, type SecurityPrincipal } from '@valdevra/security';
import { createCancellationToken } from '@valdevra/utilities';
import {
  AGENT_TYPES,
  AgentEvaluator,
  AgentInteropRegistry,
  AgentRecorder,
  AgentRegistry,
  AgentReplayer,
  AgentRuntime,
  AgentSessionManager,
  AgentTelemetryCollector,
  AiRegistry,
  ApprovalManager,
  ContextCache,
  ContextManager,
  ContractTestAiProvider,
  InMemoryAgentArtifactStore,
  InMemoryKnowledgeRetriever,
  InMemoryScopedMemoryStore,
  InMemoryToolCredentialProvider,
  ModelRouter,
  PlanningEngine,
  ToolBroker,
  ToolsetRegistry,
  assertProviderConfigured,
  createAgentTool,
  createToolsFromApiSpec,
  validateAgentDefinition,
  type AiProvider,
} from '../src/index.ts';

const devPrincipal: SecurityPrincipal = {
  id: 'user_dev',
  kind: 'user',
  roles: ['developer'],
  projectScopes: ['*'],
};

const viewerPrincipal: SecurityPrincipal = {
  id: 'user_viewer',
  kind: 'user',
  roles: ['viewer'],
  projectScopes: ['*'],
};

function makeRuntime() {
  const authorization = new AuthorizationEngine();
  const credentials = new InMemoryToolCredentialProvider();
  const tools = new ToolBroker(authorization, { credentials });
  const ai = new AiRegistry();
  ai.register(new ContractTestAiProvider(), { setAsDefault: true });
  const registry = new AgentRegistry();
  const sessions = new AgentSessionManager();
  const approvals = new ApprovalManager();
  const runtime = new AgentRuntime({ registry, ai, tools, sessions, approvals });
  return { authorization, credentials, tools, ai, registry, sessions, approvals, runtime };
}

test('AgentRegistry validates definitions, rejects forbidden keys, enforces transitions, and disposes', () => {
  assert.equal(AGENT_TYPES.length, 13);

  const registry = new AgentRegistry();
  const bad = validateAgentDefinition(
    JSON.parse('{"id":"a","name":"A","role":"r","allowedTools":[],"metadata":{"__proto__":{"polluted":true}}}'),
  );
  assert.equal(bad.valid, false);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);

  assert.throws(
    () =>
      registry.registerFromJson(
        JSON.stringify({ id: '', name: 'No Id', role: 'r', allowedTools: [] }),
      ),
    ValidationError,
  );

  const rec = registry.registerFromJson(
    JSON.stringify({
      id: 'agent-alpha',
      name: 'Alpha',
      role: 'planner',
      type: 'planner',
      allowedTools: ['search'],
      limits: { maxSteps: 4 },
    }),
  );
  assert.equal(rec.state, 'registered');
  assert.equal(registry.has('agent-alpha'), true);

  assert.throws(
    () => registry.register({ id: 'agent-alpha', name: 'Dup', role: 'r', allowedTools: [] }),
    ValidationError,
  );

  const configured = registry.configure('agent-alpha', { description: 'Updated' });
  assert.equal(configured.state, 'configured');
  assert.equal(configured.definition.description, 'Updated');

  const running = registry.transition('agent-alpha', 'running');
  assert.equal(running.state, 'running');
  assert.throws(() => registry.transition('agent-alpha', 'initialized'), LifecycleError);

  registry.transition('agent-alpha', 'failed', { errorMessage: 'boom' });
  assert.equal(registry.getRecord('agent-alpha')?.lastError, 'boom');

  registry.disposeAll();
  assert.equal(registry.getRecord('agent-alpha')?.state, 'disposed');
  assert.throws(() => registry.transition('agent-alpha', 'running'), LifecycleError);
});

test('ModelRouter prefers non-stub providers, respects latency/cost/context, and ContractTestAiProvider handles directives', async () => {
  const ai = new AiRegistry();
  const stub = new ContractTestAiProvider();
  ai.register(stub, { setAsDefault: true });

  const router = new ModelRouter(ai);
  const stubRoute = router.route({ requiresTools: true });
  assert.equal(stubRoute.provider.isTestStub, true);

  assert.throws(() => router.route({ requiresVision: true }), (err: unknown) => {
    return err instanceof IntegrationError && err.code === 'AI_NO_MATCHING_MODEL';
  });

  const liveProvider: AiProvider = {
    id: 'mock-live-provider',
    displayName: 'Mock Live Provider',
    isTestStub: false,
    listModels: () => [
      {
        id: 'expensive-fast',
        displayName: 'Expensive Fast',
        supportsStreaming: true,
        supportsTools: true,
        supportsStructuredOutput: true,
        maxContextTokens: 64000,
        costPer1kInputTokens: 0.02,
        costPer1kOutputTokens: 0.04,
        latencyTier: 'fast',
      },
      {
        id: 'cheap-balanced-large',
        displayName: 'Cheap Balanced Large',
        supportsStreaming: true,
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: true,
        maxContextTokens: 200000,
        costPer1kInputTokens: 0.001,
        costPer1kOutputTokens: 0.003,
        latencyTier: 'balanced',
      },
    ],
    complete: (req) => stub.complete(req),
    streamComplete: (req) => stub.streamComplete(req),
  };
  ai.register(liveProvider);

  assert.equal(router.route({ requiresTools: true }).model.id, 'cheap-balanced-large');
  assert.equal(
    router.route({ requiresTools: true, preferredLatencyTier: 'fast' }).model.id,
    'expensive-fast',
  );
  assert.equal(
    router.route({ minContextTokens: 128000, maxCostPer1kTokens: 0.005 }).model.id,
    'cheap-balanced-large',
  );
  assert.throws(() => router.route({ minContextTokens: 500000 }), IntegrationError);

  const jsonRes = await stub.complete({
    messages: [{ role: 'user', content: '/json {"ok":true,"count":2}' }],
    responseFormat: 'json',
  });
  assert.deepEqual(JSON.parse(jsonRes.content), { ok: true, count: 2 });

  const afterTool = await stub.complete({
    messages: [
      { role: 'user', content: '/tool ping {}' },
      { role: 'tool', name: 'ping', toolCallId: 'tc_1', content: 'pong' },
    ],
    tools: [{ name: 'ping', description: 'Ping' }],
  });
  assert.equal(afterTool.finishReason, 'stop');
  assert.match(afterTool.content, /pong/);

  const token = createCancellationToken();
  token.cancel('stop-now');
  await assert.rejects(() =>
    stub.complete({ messages: [{ role: 'user', content: 'hello' }], token }),
  );
});

test('AgentSessionManager enforces 5-scope precedence, snapshots, isolation, and event redaction', () => {
  const manager = new AgentSessionManager();
  assert.equal(manager.isDurableAcrossRestarts, false);

  const s = manager.create({
    agentId: 'coder',
    projectId: 'proj-1',
    userId: 'u-1',
    initialState: { key: 'session-val', onlySession: 1 },
  });

  manager.setState(s.sessionId, 'project', 'key', 'project-val');
  manager.setState(s.sessionId, 'project', 'pOnly', true);
  manager.setState(s.sessionId, 'user', 'key', 'user-val');
  manager.setState(s.sessionId, 'agent', 'key', 'agent-val');
  manager.setState(s.sessionId, 'temp', 'key', 'temp-val');

  assert.equal(manager.getMergedState(s.sessionId)['key'], 'temp-val');
  assert.equal(manager.getMergedState(s.sessionId)['pOnly'], true);

  manager.clearTemp(s.sessionId);
  assert.equal(manager.getMergedState(s.sessionId)['key'], 'session-val');

  // Prototype-safe merge & invalid key guard
  assert.throws(() => manager.setState(s.sessionId, 'session', '__proto__', {}), ValidationError);
  manager.mergeState(
    s.sessionId,
    'session',
    JSON.parse('{"safe":"ok","__proto__":{"polluted":true}}') as Record<string, unknown>,
  );
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  assert.equal(manager.getState(s.sessionId, 'session')['safe'], 'ok');

  // Snapshot & restore
  manager.appendMessage(s.sessionId, { role: 'user', content: 'first' });
  const snap = manager.createSnapshot(s.sessionId, 'before-change');
  manager.setState(s.sessionId, 'session', 'key', 'mutated');
  manager.appendMessage(s.sessionId, { role: 'assistant', content: 'second' });
  manager.restoreSnapshot(s.sessionId, snap.id);
  assert.equal(manager.getState(s.sessionId, 'session')['key'], 'session-val');
  assert.equal(manager.get(s.sessionId)?.messages.length, 1);

  // Redaction of sensitive payload keys
  const rawSecret = 'super-secret-value-123';
  const ev = manager.appendEvent(s.sessionId, {
    type: 'tool_call',
    payload: { apiKey: rawSecret, label: 'visible' },
  });
  assert.notEqual(ev.payload?.['apiKey'], rawSecret);
  assert.equal(ev.payload?.['label'], 'visible');

  // Isolation boundaries
  assert.throws(() => manager.get(s.sessionId, { projectId: 'proj-2' }), AuthorizationError);
  assert.throws(
    () => manager.get(s.sessionId, { projectId: 'proj-1', userId: 'u-2' }),
    AuthorizationError,
  );
});

test('InMemoryScopedMemoryStore ranks by overlap + importance and enforces strict isolation', async () => {
  const store = new InMemoryScopedMemoryStore();
  assert.equal(store.isDurableAcrossRestarts, false);

  const m1 = await store.ingest(
    { id: 'shared-id', scope: 'project', content: 'Invoice billing schema uses decimal cents', tags: ['billing'], importance: 0.4 },
    { projectId: 'p1', userId: 'u1', agentId: 'a1' },
  );
  await store.ingest(
    { scope: 'project', content: 'Invoice billing audit policy requires approval', tags: ['billing', 'policy'], importance: 0.95 },
    { projectId: 'p1', userId: 'u1', agentId: 'a1' },
  );
  const userMem = await store.ingest(
    { scope: 'user', content: 'Prefers concise billing tables', tags: ['billing'], importance: 0.8 },
    { projectId: 'p1', userId: 'u1' },
  );
  await store.ingest(
    { scope: 'agent', content: 'Agent private billing note', tags: ['billing'], importance: 0.9 },
    { projectId: 'p1', agentId: 'a1' },
  );

  const ranked = await store.search({ text: 'invoice billing', tags: ['billing'] }, { projectId: 'p1', userId: 'u2', agentId: 'a2' });
  assert.equal(ranked.length, 2);
  assert.match(ranked[0]!.record.content, /audit policy/);

  await assert.rejects(() => store.get(userMem.id, { projectId: 'p1', userId: 'u2' }), AuthorizationError);
  await assert.rejects(
    () => store.ingest({ id: 'shared-id', scope: 'project', content: 'hijack' }, { projectId: 'p2', userId: 'u2' }),
    AuthorizationError,
  );

  const updated = await store.update(m1.id, { importance: 1 }, { projectId: 'p1' });
  assert.equal(updated.importance, 1);
  assert.equal(await store.delete(m1.id, { projectId: 'p1' }), true);
});

test('InMemoryAgentArtifactStore handles versioning, binary payloads, sharing, isolation, and cleanup', async () => {
  const store = new InMemoryAgentArtifactStore();
  assert.equal(store.isDurableAcrossRestarts, false);

  const v1 = await store.create({
    name: 'report.txt',
    mimeType: 'text/plain',
    data: 'v1 body',
    projectId: 'p1',
    sessionId: 's1',
    ownerId: 'owner-1',
    sharedWithUser: false,
  });
  assert.equal(v1.version, 1);

  const v2 = await store.update(
    v1.id,
    { data: new Uint8Array([1, 2, 3, 4]), mimeType: 'application/octet-stream' },
    { projectId: 'p1', actorId: 'owner-1' },
  );
  assert.equal(v2.version, 2);
  assert.equal(v2.byteLength, 4);
  assert.equal((await store.getVersion(v1.id, 1, { projectId: 'p1', actorId: 'owner-1' }))?.data, 'v1 body');
  assert.equal((await store.listVersions(v1.id, { projectId: 'p1', actorId: 'owner-1' })).length, 2);

  await assert.rejects(() => store.get(v1.id, { projectId: 'p1', actorId: 'other' }), AuthorizationError);

  const shared = await store.create({
    name: 'shared.md',
    mimeType: 'text/markdown',
    data: 'hello',
    projectId: 'p1',
    sessionId: 's1',
    ownerId: 'owner-1',
    sharedWithUser: true,
  });
  assert.equal((await store.get(shared.id, { projectId: 'p1', actorId: 'other' }))?.name, 'shared.md');
  await assert.rejects(() => store.delete(shared.id, { projectId: 'p1', actorId: 'other' }), AuthorizationError);

  const removed = await store.cleanupSession('p1', 's1');
  assert.equal(removed, 2);
  assert.equal(await store.get(v1.id, { projectId: 'p1', actorId: 'owner-1' }), undefined);
});

test('ContextManager preserves pinned items with warning, compresses, caches with TTL, and compacts events', async () => {
  const cache = new ContextCache();
  const cm = new ContextManager({ cache });
  const now = 10_000;

  const overBudget = await cm.assemble(
    [
      { id: 'pin-1', kind: 'system_instruction', content: 'A'.repeat(100), priority: 100, pinned: true, tokens: 30 },
      { id: 'pin-2', kind: 'agent_identity', content: 'B'.repeat(100), priority: 90, pinned: true, tokens: 30 },
      { id: 'flex-1', kind: 'memory', content: 'C'.repeat(40), priority: 10, tokens: 10 },
    ],
    { maxTokens: 40, nowMs: now },
  );
  assert.equal(overBudget.items.length, 2);
  assert.equal(overBudget.dropped.length, 1);
  assert.equal(overBudget.warnings.length, 1);

  const assembled = await cm.assemble(
    [
      { id: 'expired', kind: 'custom', content: 'stale', priority: 999, expiresAtMs: now - 1 },
      { id: 'big', kind: 'knowledge', content: 'X'.repeat(200), priority: 50, tokens: 50 },
      { id: 'small', kind: 'memory', content: 'keep', priority: 80, tokens: 5 },
    ],
    {
      maxTokens: 20,
      nowMs: now,
      cacheKey: 'proj:1:ctx',
      cacheTtlMs: 1000,
      compress: () => 'short',
    },
  );
  assert.equal(assembled.cacheHit, false);
  assert.equal(assembled.items.length, 2);
  assert.equal(assembled.items[1]?.metadata?.['compressed'], true);

  const hit = await cm.assemble([], { maxTokens: 20, nowMs: now + 500, cacheKey: 'proj:1:ctx' });
  assert.equal(hit.cacheHit, true);

  const expiredHit = await cm.assemble([], { maxTokens: 20, nowMs: now + 1500, cacheKey: 'proj:1:ctx' });
  assert.equal(expiredHit.cacheHit, false);

  cache.set('pref:a', assembled, 5000, now);
  cache.set('pref:b', assembled, 5000, now);
  assert.equal(cache.invalidateByPrefix('pref:'), 2);

  const sessions = new AgentSessionManager();
  const s = sessions.create({ agentId: 'a', projectId: 'p' });
  const pinnedEv = sessions.appendEvent(s.sessionId, { type: 'user_message' });
  sessions.appendEvent(s.sessionId, { type: 'approval_requested' });
  sessions.appendEvent(s.sessionId, { type: 'error' });
  sessions.appendEvent(s.sessionId, { type: 'model_request' });
  sessions.appendEvent(s.sessionId, { type: 'model_response' });
  sessions.appendEvent(s.sessionId, { type: 'assistant_message' });
  const compacted = cm.compactEvents(sessions.getEvents(s.sessionId), {
    keepRecent: 2,
    pinnedIds: [pinnedEv.id],
  });
  assert.equal(compacted.compactedCount, 1);
  assert.ok(compacted.kept.some((e) => e.id === pinnedEv.id));
  assert.ok(compacted.kept.some((e) => e.type === 'approval_requested'));
  assert.ok(compacted.kept.some((e) => e.type === 'error'));
});

test('ToolsetRegistry, InMemoryToolCredentialProvider, ApprovalManager, createAgentTool, and createToolsFromApiSpec work end-to-end', async () => {
  const authorization = new AuthorizationEngine();
  const creds = new InMemoryToolCredentialProvider();
  const broker = new ToolBroker(authorization, { credentials: creds });
  const toolsets = new ToolsetRegistry(broker);

  let disposed = false;
  broker.registerTool({ name: 'ns:dup', description: 'existing', requiresApproval: false, execute: () => 'x' });
  assert.throws(
    () =>
      toolsets.install({
        id: 'ts-bad',
        name: 'Bad',
        version: '1.0.0',
        namespace: 'ns',
        tools: [
          { name: 'first', description: '1', requiresApproval: false, execute: () => 1 },
          { name: 'dup', description: '2', requiresApproval: false, execute: () => 2 },
        ],
      }),
    ValidationError,
  );
  assert.equal(broker.hasTool('ns:first'), false);

  const names = toolsets.install({
    id: 'ts-good',
    name: 'Good',
    version: '1.0.0',
    namespace: 'math',
    tools: [{ name: 'add', description: 'add', requiresApproval: false, execute: () => 4 }],
    dispose: () => {
      disposed = true;
    },
  });
  assert.deepEqual(names, ['math:add']);
  assert.equal(toolsets.disable('ts-good'), true);
  assert.equal(broker.hasTool('math:add'), false);
  assert.equal(toolsets.enable('ts-good'), true);
  assert.equal(broker.hasTool('math:add'), true);
  assert.equal(await toolsets.uninstall('ts-good'), true);
  assert.equal(disposed, true);

  // Credentials
  const secretVal = 'tok_' + 'abc123xyz';
  creds.set({
    name: 'api-token',
    scope: 'crm',
    value: secretVal,
    projectId: 'p1',
    allowedPrincipalIds: ['user_dev'],
    expiresAtMs: 5000,
  });
  assert.equal(creds.resolve({ name: 'api-token', scope: 'crm', projectId: 'p1', principal: devPrincipal, nowMs: 1000 }), secretVal);
  assert.equal(creds.resolve({ name: 'api-token', scope: 'crm', projectId: 'p1', principal: viewerPrincipal, nowMs: 1000 }), undefined);
  assert.equal(creds.resolve({ name: 'api-token', scope: 'crm', projectId: 'p1', principal: devPrincipal, nowMs: 6000 }), undefined);
  const metaJson = JSON.stringify(creds.listMetadata('p1'));
  assert.equal(metaJson.includes(secretVal), false);
  assert.equal(metaJson.includes('allowedPrincipalIds'), false);
  assert.equal(creds.revoke('api-token', 'crm', 'p1'), true);
  assert.equal(creds.resolve({ name: 'api-token', scope: 'crm', projectId: 'p1', principal: devPrincipal, nowMs: 1000 }), undefined);

  // ApprovalManager
  const approvals = new ApprovalManager();
  const req = approvals.request({
    projectId: 'p1',
    action: 'deploy',
    reason: 'ship it',
    requestedBy: 'user_dev',
    rawInput: { password: 'hidden-password', target: 'staging' },
  });
  assert.notEqual((req.inputPreview as Record<string, unknown>)['password'], 'hidden-password');
  assert.equal(approvals.decide(req.id, { approved: true, decidedBy: 'admin' }).status, 'approved');
  assert.throws(() => approvals.decide(req.id, { approved: false, decidedBy: 'admin' }), OperationalError);

  const stale = approvals.request({ projectId: 'p1', action: 'old', reason: 'ttl', requestedBy: 'u', ttlMs: 100 });
  assert.equal(approvals.expireStale(Date.now() + 10_000), 1);
  assert.equal(approvals.get(stale.id)?.status, 'expired');

  const cb = approvals.createCallback(() => ({ approved: true, decidedBy: 'reviewer' }));
  assert.equal(await cb({ toolName: 't', projectId: 'p1', principal: devPrincipal, input: {} }), true);

  // createAgentTool
  let seenPrincipal: SecurityPrincipal | undefined;
  const agentTool = createAgentTool({
    agent: { id: 'sub', name: 'Sub', role: 'coder', allowedTools: [] },
    maxDelegationDepth: 2,
    runner: {
      run: async (opts) => {
        seenPrincipal = opts.principal;
        return { status: 'completed', output: `ran:${opts.objective}` };
      },
    },
  });
  broker.registerTool(agentTool);
  const subOut = await broker.invoke<{ objective: string }, { output: string }>({
    toolName: 'agent:sub',
    projectId: 'p1',
    principal: devPrincipal,
    args: { objective: 'hello' },
  });
  assert.equal(subOut.output, 'ran:hello');
  assert.deepEqual(seenPrincipal?.projectScopes, ['p1']);
  assert.equal(Object.isFrozen(seenPrincipal), true);
  await assert.rejects(
    () =>
      broker.invoke({
        toolName: 'agent:sub',
        projectId: 'p1',
        principal: devPrincipal,
        args: { objective: 'too deep', delegationDepth: 2 },
      }),
    OperationalError,
  );

  // createToolsFromApiSpec
  const apiTools = createToolsFromApiSpec({
    namespace: 'crm',
    baseUrl: 'https://example.invalid',
    operations: [
      { operationId: 'getUser', description: 'Get user', method: 'GET', path: '/users/:id', requiredParams: ['id'] },
      { operationId: 'deleteUser', description: 'Delete user', method: 'DELETE', path: '/users/:id', requiredParams: ['id'] },
    ],
    executor: ({ operation, params }) => ({ op: operation.operationId, id: params['id'] }),
  });
  for (const t of apiTools) broker.registerTool(t);
  assert.equal(broker.getTool('crm:deleteUser')?.requiresApproval, true);
  await assert.rejects(
    () => broker.invoke({ toolName: 'crm:getUser', projectId: 'p1', principal: devPrincipal, args: {} }),
    ValidationError,
  );
  const fetched = await broker.invoke({ toolName: 'crm:getUser', projectId: 'p1', principal: devPrincipal, args: { id: '42' } });
  assert.deepEqual(fetched, { op: 'getUser', id: '42' });
});

test('PlanningEngine detects cycles/missing deps, orders tasks, revises, tracks ReAct, and verifies completion', () => {
  const planner = new PlanningEngine();
  assert.throws(
    () =>
      planner.createPlan({
        projectId: 'p1',
        objective: 'cycle',
        tasks: [
          { id: 'a', title: 'A', dependsOn: ['b'] },
          { id: 'b', title: 'B', dependsOn: ['a'] },
        ],
      }),
    DependencyError,
  );
  assert.throws(
    () =>
      planner.createPlan({
        projectId: 'p1',
        objective: 'missing',
        tasks: [{ id: 'a', title: 'A', dependsOn: ['ghost'] }],
      }),
    DependencyError,
  );

  const plan = planner.createPlan({
    projectId: 'p1',
    objective: 'Ship feature',
    tasks: [
      { id: 't2', title: 'Build', dependsOn: ['t1'] },
      { id: 't1', title: 'Design' },
    ],
  });
  assert.deepEqual(
    planner.getTopologicalOrder(plan.id).map((t) => t.id),
    ['t1', 't2'],
  );
  assert.deepEqual(
    planner.getReadyTasks(plan.id).map((t) => t.id),
    ['t1'],
  );

  planner.updateTaskStatus(plan.id, 't1', 'completed', { output: 'done' });
  assert.equal(planner.evaluateProgress(plan.id).percentComplete, 50);

  const revised = planner.revisePlan(plan.id, {
    reason: 'Add verify',
    addTasks: [{ id: 't3', title: 'Verify', dependsOn: ['t2'] }],
  });
  assert.equal(revised.version, 2);
  assert.equal(revised.revisions.length, 2);

  planner.recordThoughtActionObservation(plan.id, {
    thought: 'Need to build next',
    action: 'run-build',
    observation: 'ok',
  });
  assert.equal(planner.getPlan(plan.id)?.trace.length, 1);
  assert.equal(planner.verifyCompletion(plan.id).complete, false);

  planner.updateTaskStatus(plan.id, 't2', 'completed');
  planner.updateTaskStatus(plan.id, 't3', 'skipped');
  assert.equal(planner.verifyCompletion(plan.id).complete, true);
});

test('AgentRuntime supports tool loops, allowedTools denial, hooks/processors, approval pause/resume, streaming, cancellation, and orchestration', async () => {
  const { tools, ai, registry, approvals, runtime } = makeRuntime();

  tools.registerTool({
    name: 'echo-tool',
    description: 'Echoes text',
    requiresApproval: false,
    execute: (input) => ({ echoed: input }),
  });
  tools.registerTool({
    name: 'gated-tool',
    description: 'Requires approval',
    requiresApproval: true,
    execute: () => ({ applied: true }),
  });

  registry.register({
    id: 'llm-agent',
    name: 'LLM Agent',
    role: 'assistant',
    allowedTools: ['echo-tool', 'gated-tool'],
  });

  // Processors + beforeFinalResponse
  runtime.addRequestProcessor({
    name: 'tag-system',
    process: (req) => ({ ...req, systemInstruction: 'tagged' }),
  });
  runtime.addResponseProcessor({
    name: 'trim-out',
    process: (res) => ({ ...res, content: res.content.trim() }),
  });

  const toolRun = await runtime.run({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: '/tool echo-tool {"msg":"hi"}',
    principal: devPrincipal,
    hooks: {
      beforeFinalResponse: ({ output }) => ({ output: `${output} [checked]` }),
    },
  });
  assert.equal(toolRun.status, 'completed');
  assert.equal(toolRun.toolCallsExecuted, 1);
  assert.match(toolRun.output, /\[checked\]$/);

  // beforeInput short-circuit & beforeTool short-circuit
  const shortIn = await runtime.run({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: 'anything',
    principal: devPrincipal,
    hooks: { beforeInput: () => ({ shortCircuitOutput: 'blocked-early' }) },
  });
  assert.equal(shortIn.output, 'blocked-early');
  assert.equal(shortIn.stepsExecuted, 0);

  const shortTool = await runtime.run({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: '/tool gated-tool {}',
    principal: devPrincipal,
    hooks: { beforeTool: () => ({ shortCircuitResult: { cached: true } }) },
  });
  assert.equal(shortTool.status, 'completed');
  assert.match(shortTool.output, /cached/);

  // Approval pause -> approve -> resume
  const paused = await runtime.run({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: '/tool gated-tool {}',
    principal: devPrincipal,
  });
  assert.equal(paused.status, 'waiting_approval');
  assert.ok(paused.pendingApproval);
  approvals.decide(paused.pendingApproval.id, { approved: true, decidedBy: 'admin' });
  const resumed = await runtime.resume({ approvalId: paused.pendingApproval.id, principal: devPrincipal });
  assert.equal(resumed.status, 'completed');

  // Approval pause -> reject -> resume
  const pausedReject = await runtime.run({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: '/tool gated-tool {}',
    principal: devPrincipal,
  });
  approvals.decide(pausedReject.pendingApproval!.id, { approved: false, decidedBy: 'admin', note: 'nope' });
  const rejected = await runtime.resume({ approvalId: pausedReject.pendingApproval!.id, principal: devPrincipal });
  assert.equal(rejected.status, 'cancelled');
  assert.equal(rejected.errorCode, 'TOOL_APPROVAL_DENIED');

  // allowedTools denial even if provider emits an unlisted tool call
  const rogueProvider: AiProvider = {
    id: 'rogue-stub',
    displayName: 'Rogue Stub',
    isTestStub: true,
    listModels: () => [
      {
        id: 'rogue-1',
        displayName: 'Rogue 1',
        supportsStreaming: false,
        supportsTools: true,
        supportsStructuredOutput: false,
        maxContextTokens: 4096,
      },
    ],
    complete: async () => ({
      id: 'ai_1',
      providerId: 'rogue-stub',
      model: 'rogue-1',
      content: '',
      finishReason: 'tool_call',
      toolCalls: [{ id: 'tc_bad', name: 'forbidden-tool', arguments: {} }],
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      createdAt: new Date().toISOString(),
    }),
    streamComplete: async function* () {
      yield { delta: '', done: true };
    },
  };
  ai.register(rogueProvider);
  registry.register({
    id: 'restricted',
    name: 'Restricted',
    role: 'reader',
    providerId: 'rogue-stub',
    model: 'rogue-1',
    allowedTools: [],
  });
  const denied = await runtime.run({
    agentId: 'restricted',
    projectId: 'p1',
    objective: 'try tool',
    principal: devPrincipal,
  });
  assert.equal(denied.status, 'failed');
  assert.equal(denied.errorCode, 'AGENT_TOOL_NOT_ALLOWED');

  // streamRun & cancellation
  const streamTypes: string[] = [];
  for await (const ev of runtime.streamRun({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: 'stream hello world',
    principal: devPrincipal,
  })) {
    streamTypes.push(ev.type);
  }
  assert.ok(streamTypes.includes('started'));
  assert.ok(streamTypes.includes('delta'));
  assert.ok(streamTypes.includes('completed'));

  const cancelToken = createCancellationToken();
  cancelToken.cancel('abort');
  const cancelled = await runtime.run({
    agentId: 'llm-agent',
    projectId: 'p1',
    objective: 'should cancel',
    principal: devPrincipal,
    token: cancelToken,
  });
  assert.equal(cancelled.status, 'cancelled');

  // Custom agents for delegation, transfer, sequential, parallel, loop, dynamic, custom
  registry.register({
    id: 'w1',
    name: 'Worker 1',
    role: 'coder',
    allowedTools: [],
    handler: ({ objective }) => ({ output: `w1:${objective}`, statePatch: { shared: 'from-w1', a: 1 } }),
  });
  registry.register({
    id: 'w2',
    name: 'Worker 2',
    role: 'reviewer',
    allowedTools: [],
    handler: ({ objective }) => ({ output: `w2:${objective}`, statePatch: { shared: 'from-w2', b: 2 } }),
  });
  registry.register({
    id: 'w-fail',
    name: 'Worker Fail',
    role: 'coder',
    allowedTools: [],
    handler: () => {
      throw new Error('branch crash');
    },
  });

  await assert.rejects(
    () =>
      runtime.delegateTask({
        fromAgentId: 'w1',
        toAgentId: 'w2',
        projectId: 'p1',
        objective: 'deep',
        principal: devPrincipal,
        delegationDepth: 2,
        maxDelegationDepth: 2,
      }),
    OperationalError,
  );
  const transferred = await runtime.transferControl({
    fromAgentId: 'w1',
    toAgentId: 'w2',
    sessionId: toolRun.sessionId,
    projectId: 'p1',
    objective: 'handoff',
    principal: devPrincipal,
  });
  assert.equal(transferred.output, 'w2:handoff');

  const seq = await runtime.runSequential({
    agentIds: ['w1', 'w2'],
    projectId: 'p1',
    objective: 'start',
    principal: devPrincipal,
  });
  assert.equal(seq.status, 'completed');
  assert.equal(seq.output, 'w2:w1:start');

  const par = await runtime.runParallel({
    agentIds: ['w1', 'w2'],
    projectId: 'p1',
    objective: 'go',
    principal: devPrincipal,
  });
  assert.equal(par.status, 'completed');
  assert.equal(par.conflicts.length, 1);
  assert.equal(par.conflicts[0]?.key, 'shared');

  const parFail = await runtime.runParallel({
    agentIds: ['w1', 'w-fail'],
    projectId: 'p1',
    objective: 'go',
    principal: devPrincipal,
  });
  assert.equal(parFail.status, 'failed');
  assert.equal(parFail.results.find((r) => r.agentId === 'w1')?.status, 'completed');

  const loopOk = await runtime.runLoop({
    agentId: 'w1',
    projectId: 'p1',
    objective: 'iter',
    principal: devPrincipal,
    maxIterations: 4,
    shouldStop: (_r, iter) => iter === 2,
  });
  assert.equal(loopOk.status, 'completed');
  assert.equal(loopOk.iterations, 2);

  const loopMax = await runtime.runLoop({
    agentId: 'w1',
    projectId: 'p1',
    objective: 'iter',
    principal: devPrincipal,
    maxIterations: 2,
    shouldStop: () => false,
  });
  assert.equal(loopMax.status, 'failed');
  assert.equal(loopMax.errorCode, 'LOOP_MAX_ITERATIONS_REACHED');

  registry.register({
    id: 'coord-ok',
    name: 'Coordinator OK',
    role: 'coordinator',
    allowedTools: [],
    handler: ({ state }) => {
      const step = Number(state['step'] ?? 1);
      return step === 1 ? { output: 'route w1', nextAgentId: 'w1' } : { output: 'all done', nextAgentId: 'done' };
    },
  });
  registry.register({
    id: 'coord-repeat',
    name: 'Coordinator Repeat',
    role: 'coordinator',
    allowedTools: [],
    handler: () => ({ output: 'again', nextAgentId: 'w1' }),
  });
  registry.register({
    id: 'coord-unknown',
    name: 'Coordinator Unknown',
    role: 'coordinator',
    allowedTools: [],
    handler: () => ({ output: 'bad', nextAgentId: 'ghost' }),
  });

  const dynOk = await runtime.runDynamic({
    coordinatorAgentId: 'coord-ok',
    workerAgentIds: ['w1', 'w2'],
    projectId: 'p1',
    objective: 'coordinate',
    principal: devPrincipal,
  });
  assert.equal(dynOk.status, 'completed');

  const dynCycle = await runtime.runDynamic({
    coordinatorAgentId: 'coord-repeat',
    workerAgentIds: ['w1'],
    projectId: 'p1',
    objective: 'cycle',
    principal: devPrincipal,
    allowRepeat: false,
  });
  assert.equal(dynCycle.status, 'failed');
  assert.equal(dynCycle.errorCode, 'AGENT_ROUTING_CYCLE');

  const dynUnknown = await runtime.runDynamic({
    coordinatorAgentId: 'coord-unknown',
    workerAgentIds: ['w1'],
    projectId: 'p1',
    objective: 'unknown',
    principal: devPrincipal,
  });
  assert.equal(dynUnknown.status, 'failed');
  assert.equal(dynUnknown.errorCode, 'AGENT_ROUTE_UNKNOWN');

  const custom = await runtime.runCustom(async () => ({
    status: 'completed',
    output: 'custom-ok',
    mergedState: { ok: true },
  }));
  assert.equal(custom.mode, 'custom');
  assert.equal(custom.output, 'custom-ok');
});

test('KnowledgeRetriever, Recorder/Replayer, Evaluator, TelemetryCollector, and InteropRegistry uphold contracts', async () => {
  const kb = new InMemoryKnowledgeRetriever({ chunkSizeChars: 100, overlapChars: 20 });
  const chunks = kb.ingest({
    id: 'doc-1',
    projectId: 'p1',
    source: 'docs/auth.md',
    title: 'Auth Guide',
    content: 'Valdevra RBAC authorization enforces least privilege permissions across projects. '.repeat(3),
    metadata: { category: 'security' },
  });
  assert.ok(chunks.length >= 2);
  const replaced = kb.ingest({
    id: 'doc-1',
    projectId: 'p1',
    source: 'docs/auth.md',
    content: 'Short updated authorization guide.',
    metadata: { category: 'security' },
  });
  assert.equal(replaced.length, 1);
  assert.equal((await kb.search({ projectId: 'p1', query: 'authorization', metadataFilter: { category: 'billing' } })).length, 0);
  assert.equal((await kb.retrieve({ projectId: 'p1', query: 'authorization' })).length, 1);

  const { tools, registry, runtime } = makeRuntime();
  const recorder = new AgentRecorder({ id: 'tr-1' });
  const telemetry = new AgentTelemetryCollector();
  assert.equal(telemetry.captureSensitiveContent, false);
  runtime.usePlugin(recorder.createPlugin());
  runtime.usePlugin(telemetry.createPlugin());

  tools.registerTool({
    name: 'login-check',
    description: 'Check',
    requiresApproval: false,
    execute: () => ({ ok: true }),
  });
  registry.register({ id: 'a1', name: 'A1', role: 'r', allowedTools: ['login-check'] });

  const secretKey = 'sec_' + '987654321';
  const res = await runtime.run({
    agentId: 'a1',
    projectId: 'p1',
    objective: `/tool login-check {"apiKey":"${secretKey}","password":"pw-secret"}`,
    principal: devPrincipal,
  });
  const trace = recorder.getTrace(res.sessionId);
  const toolEntry = trace.entries.find((e) => e.kind === 'tool');
  assert.ok(toolEntry);
  assert.equal(JSON.stringify(toolEntry.data).includes(secretKey), false);
  assert.equal(JSON.stringify(toolEntry.data).includes('pw-secret'), false);

  const replay = new AgentReplayer().replay(trace);
  assert.equal(replay.totalEntries, trace.entries.length);
  assert.ok(replay.nondeterministicCount >= 1);

  const snap = telemetry.getSnapshot();
  assert.ok(snap.totalModelCalls >= 2);
  assert.equal(snap.totalToolCalls, 1);
  assert.equal(snap.spans.some((s) => s.attributes && 'content' in s.attributes), false);

  const evaluator = new AgentEvaluator();
  const baseline = evaluator.evaluate({
    id: 'ds',
    name: 'Suite',
    cases: [
      { id: 'c1', description: 'passes', status: 'completed', actualOutput: 'ok', expectedOutput: 'ok' },
      { id: 'c2', description: 'fails', status: 'failed', actualOutput: 'bad', expectedOutput: 'ok' },
    ],
  });
  const candidate = evaluator.evaluate({
    id: 'ds',
    name: 'Suite',
    cases: [
      { id: 'c1', description: 'regressed', status: 'failed', actualOutput: 'bad', expectedOutput: 'ok' },
      { id: 'c2', description: 'improved', status: 'completed', actualOutput: 'ok', expectedOutput: 'ok' },
    ],
  });
  const diff = evaluator.compareReports(baseline, candidate);
  assert.deepEqual(diff.regressions, ['c1']);
  assert.deepEqual(diff.improvements, ['c2']);

  const interop = new AgentInteropRegistry();
  interop.registerCard({
    id: 'ext-1',
    name: 'External',
    version: '1.0.0',
    description: 'Remote',
    capabilities: ['review'],
    protocol: 'a2a',
  });
  assert.equal(interop.listCards().length, 1);
  await assert.rejects(
    () => interop.invokeRemote('missing', { targetAgentId: 'ext-1', projectId: 'p1', objective: 'hi' }),
    (err: unknown) => err instanceof IntegrationError && err.code === 'REMOTE_AGENT_PROVIDER_MISSING',
  );
  interop.registerProvider({
    id: 'a2a-mock',
    supportsLiveNetwork: false,
    discover: () => [],
    invoke: async () => ({ status: 'completed', output: 'remote-ok' }),
  });
  const remoteRes = await interop.invokeRemote('a2a-mock', {
    targetAgentId: 'ext-1',
    projectId: 'p1',
    objective: 'hi',
  });
  assert.equal(remoteRes.output, 'remote-ok');

  assert.throws(() => assertProviderConfigured(undefined, 'browser'), OperationalError);
  assert.equal(assertProviderConfigured('ok', 'browser'), 'ok');
});

test('AgentRuntime timeout cancels effective token and blocks late handler completion from mutating session', async () => {
  const { registry, runtime } = makeRuntime();

  let tokenCancelled = false;
  let releaseHandler: (() => void) | undefined;
  registry.register({
    id: 'slow-agent',
    name: 'Slow',
    role: 'worker',
    allowedTools: [],
    handler: async (ctx) => {
      ctx.token?.onCancel(() => {
        tokenCancelled = true;
      });
      await new Promise<void>((resolve) => {
        releaseHandler = resolve;
      });
      return { output: 'late-output' };
    },
  });

  const res = await runtime.run({
    agentId: 'slow-agent',
    projectId: 'p1',
    objective: 'wait',
    principal: devPrincipal,
    timeoutMs: 25,
  });
  assert.equal(res.status, 'failed');
  assert.equal(res.errorCode, 'AGENT_TIMEOUT');
  assert.equal(tokenCancelled, true);

  releaseHandler?.();
  await new Promise((r) => setTimeout(r, 15));

  const session = runtime.sessions.get(res.sessionId, { projectId: 'p1' });
  assert.equal(session?.status, 'failed');
  assert.equal(session?.messages.some((m) => m.role === 'assistant'), false);
});

test('AgentRuntime isolates cross-project delegation/transfer/resume, validates timeoutMs, and preserves orchestration status', async () => {
  const { registry, runtime, sessions, tools } = makeRuntime();
  let releaseTool: (() => void) | undefined;

  tools.registerTool({
    name: 'gated-op',
    description: 'Requires approval',
    requiresApproval: true,
    execute: () => ({ ok: true }),
  });
  tools.registerTool({
    name: 'slow-op',
    description: 'Resolves after timeout',
    requiresApproval: false,
    execute: async () => {
      await new Promise<void>((resolve) => {
        releaseTool = resolve;
      });
      return { stale: true };
    },
  });

  registry.register({
    id: 'worker-a',
    name: 'Worker A',
    role: 'worker',
    allowedTools: ['gated-op', 'slow-op'],
  });
  registry.register({
    id: 'worker-b',
    name: 'Worker B',
    role: 'worker',
    allowedTools: [],
    handler: () => ({ output: 'done-b' }),
  });
  registry.register({
    id: 'coord',
    name: 'Coordinator',
    role: 'coordinator',
    allowedTools: [],
    handler: ({ state }) => ({
      output: '/tool gated-op {}',
      nextAgentId: state['routeTo'] === 'worker-a' ? 'worker-a' : 'done',
    }),
  });

  const p1Session = sessions.create({ agentId: 'worker-a', projectId: 'p1' });
  const beforeCount = p1Session.events.length;

  await assert.rejects(
    () =>
      runtime.delegateTask({
        fromAgentId: 'worker-a',
        toAgentId: 'worker-b',
        projectId: 'p2',
        parentSessionId: p1Session.sessionId,
        objective: 'cross-project',
        principal: devPrincipal,
      }),
    AuthorizationError,
  );
  await assert.rejects(
    () =>
      runtime.transferControl({
        fromAgentId: 'worker-a',
        toAgentId: 'worker-b',
        projectId: 'p2',
        sessionId: p1Session.sessionId,
        objective: 'cross-project',
        principal: devPrincipal,
      }),
    AuthorizationError,
  );
  assert.equal(sessions.getEvents(p1Session.sessionId, { projectId: 'p1' }).length, beforeCount);

  const p2Only: SecurityPrincipal = {
    id: 'user_p2',
    kind: 'user',
    roles: ['developer'],
    projectScopes: ['p2'],
  };
  const paused = await runtime.run({
    agentId: 'worker-a',
    projectId: 'p1',
    objective: '/tool gated-op {}',
    principal: devPrincipal,
  });
  assert.equal(paused.status, 'waiting_approval');
  await assert.rejects(
    () => runtime.resume({ approvalId: paused.pendingApproval!.id, principal: p2Only }),
    AuthorizationError,
  );

  for (const badTimeout of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      () =>
        runtime.run({
          agentId: 'worker-b',
          projectId: 'p1',
          objective: 'bad timeout',
          principal: devPrincipal,
          timeoutMs: badTimeout,
        }),
      (err: unknown) => err instanceof ValidationError && err.code === 'AGENT_TIMEOUT_INVALID',
    );
  }

  const loopRes = await runtime.runLoop({
    agentId: 'worker-a',
    projectId: 'p1',
    objective: '/tool gated-op {}',
    principal: devPrincipal,
    maxIterations: 2,
    shouldStop: () => false,
  });
  assert.equal(loopRes.status, 'waiting_approval');

  const dynWaiting = await runtime.runDynamic({
    coordinatorAgentId: 'coord',
    workerAgentIds: ['worker-a'],
    projectId: 'p1',
    objective: 'route',
    principal: devPrincipal,
    initialState: { routeTo: 'worker-a' },
  });
  assert.equal(dynWaiting.status, 'waiting_approval');

  const cancelToken = createCancellationToken();
  registry.register({
    id: 'cancelling-worker',
    name: 'Cancelling',
    role: 'worker',
    allowedTools: [],
    handler: () => {
      cancelToken.cancel('stop');
      cancelToken.throwIfCancelled();
      return { output: 'never' };
    },
  });
  registry.register({
    id: 'coord-cancel',
    name: 'Coord Cancel',
    role: 'coordinator',
    allowedTools: [],
    handler: () => ({ output: 'go', nextAgentId: 'cancelling-worker' }),
  });
  const dynCancelRes = await runtime.runDynamic({
    coordinatorAgentId: 'coord-cancel',
    workerAgentIds: ['cancelling-worker'],
    projectId: 'p1',
    objective: 'cancel-worker',
    principal: devPrincipal,
    token: cancelToken,
  });
  assert.equal(dynCancelRes.status, 'cancelled');

  const slowToolRun = await runtime.run({
    agentId: 'worker-a',
    projectId: 'p1',
    objective: '/tool slow-op {}',
    principal: devPrincipal,
    timeoutMs: 25,
  });
  assert.equal(slowToolRun.status, 'failed');
  assert.equal(slowToolRun.errorCode, 'AGENT_TIMEOUT');
  releaseTool?.();
  await new Promise((r) => setTimeout(r, 15));
  const slowSession = sessions.get(slowToolRun.sessionId, { projectId: 'p1' });
  assert.equal(slowSession?.messages.some((m) => m.role === 'tool'), false);
});

test('Credentials, toolsets, approvals, API spec tools, and knowledge retriever enforce safety invariants', async () => {
  const { credentials, tools, approvals } = makeRuntime();

  credentials.set({ name: 'd', scope: 'c', projectId: 'a::b', value: 'v1' });
  credentials.set({ name: 'd', scope: 'b::c', projectId: 'a', value: 'v2' });
  credentials.set({ name: 'k', scope: 's', projectId: '*', value: 'literal-star' });
  credentials.set({ name: 'k', scope: 's', value: 'global-val' });
  credentials.set({ name: 'locked', scope: 's', projectId: 'p1', value: 'nope', allowedPrincipalIds: [] });

  assert.equal(credentials.resolve({ name: 'd', scope: 'c', projectId: 'a::b', principal: devPrincipal }), 'v1');
  assert.equal(credentials.resolve({ name: 'd', scope: 'b::c', projectId: 'a', principal: devPrincipal }), 'v2');
  assert.equal(credentials.resolve({ name: 'k', scope: 's', projectId: 'other', principal: devPrincipal }), 'global-val');
  assert.equal(credentials.resolve({ name: 'k', scope: 's', projectId: '*', principal: devPrincipal }), 'literal-star');
  assert.equal(credentials.resolve({ name: 'locked', scope: 's', projectId: 'p1', principal: devPrincipal }), undefined);

  const toolsets = new ToolsetRegistry(tools);
  toolsets.install({
    id: 'ts-1',
    name: 'TS 1',
    version: '1.0.0',
    tools: [
      { name: 't-one', description: 'one', requiresApproval: false, execute: () => 1 },
      { name: 't-two', description: 'two', requiresApproval: false, execute: () => 2 },
    ],
  });
  assert.equal(toolsets.disable('ts-1'), true);
  tools.registerTool({ name: 't-two', description: 'conflict', requiresApproval: false, execute: () => 99 });
  assert.throws(
    () => toolsets.enable('ts-1'),
    (err: unknown) => err instanceof ValidationError && err.code === 'TOOL_NAME_COLLISION',
  );
  assert.equal(tools.hasTool('t-one'), false);
  assert.equal(toolsets.list().find((t) => t.id === 'ts-1')?.enabled, false);

  const req = approvals.request({
    id: 'apr-fixed',
    projectId: 'p1',
    action: 'batch',
    reason: 'test',
    requestedBy: 'u1',
    rawInput: [{ name: 'ok', apiKey: 'secret-123' }],
  });
  assert.deepEqual(req.inputPreview, [{ name: 'ok', apiKey: '[REDACTED]' }]);
  assert.throws(
    () =>
      approvals.request({
        id: 'apr-fixed',
        projectId: 'p2',
        action: 'hijack',
        reason: 'dup',
        requestedBy: 'u2',
      }),
    (err: unknown) => err instanceof ValidationError && err.code === 'APPROVAL_ALREADY_EXISTS',
  );

  for (const badUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'not-a-url']) {
    assert.throws(
      () => createToolsFromApiSpec({ baseUrl: badUrl, operations: [], executor: () => ({}) }),
      (err: unknown) => err instanceof ValidationError && err.code === 'API_SPEC_BASE_URL_INVALID',
    );
  }
  const [apiTool] = createToolsFromApiSpec({
    baseUrl: 'https://api.example.com',
    operations: [{ operationId: 'getItem', description: 'Get', method: 'GET', path: '/items', requiredParams: ['toString'] }],
    executor: ({ params }) => params,
  });
  assert.throws(
    () => apiTool!.validateInput!({}),
    (err: unknown) => err instanceof ValidationError && err.code === 'API_TOOL_PARAM_MISSING',
  );
  const sanitized = apiTool!.validateInput!(JSON.parse('{"toString":"own","__proto__":{"polluted":true}}')) as Record<string, unknown>;
  assert.equal(Object.hasOwn(sanitized, '__proto__'), false);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);

  const retriever = new InMemoryKnowledgeRetriever({ chunkSizeChars: 80, overlapChars: 0, maxChunks: 10 });
  retriever.ingest({ id: 'shared-doc', projectId: 'p1', source: 's1', content: 'alpha project-one-token', metadata: { kind: 'doc' } });
  retriever.ingest({ id: 'shared-doc', projectId: 'p2', source: 's2', content: 'alpha project-two-token', metadata: { kind: 'doc' } });
  assert.equal((await retriever.search({ projectId: 'p1', query: 'project-one-token' })).length, 1);
  assert.equal((await retriever.search({ projectId: 'p2', query: 'project-two-token' })).length, 1);
  assert.equal(
    (await retriever.search({ projectId: 'p1', query: 'alpha', metadataFilter: { toString: Object.prototype.toString } })).length,
    0,
  );
  assert.equal(retriever.removeDocument('shared-doc', 'p1'), 1);
  assert.equal((await retriever.search({ projectId: 'p2', query: 'project-two-token' })).length, 1);
  for (let i = 0; i < 15; i++) {
    retriever.ingest({ projectId: 'p3', source: `s-${i}`, content: `docitem_${i}` });
  }
  assert.equal((await retriever.search({ projectId: 'p3', query: 'docitem_0' })).length, 0);
  assert.equal((await retriever.search({ projectId: 'p3', query: 'docitem_14' })).length, 1);
  assert.equal((await retriever.search({ projectId: 'p3', query: 'docitem_14', limit: -1 })).length, 0);
});

test('Sessions, memory, artifacts, agents, context, operations, and planning enforce isolation and bounds', async () => {
  // Sessions: colon-tuple isolation, guarded delete, message cap, scope bucket cap
  const sessions = new AgentSessionManager({ maxMessagesPerSession: 2, maxScopeBuckets: 2 });
  const s1 = sessions.create({ sessionId: 's1', projectId: 'a:b', userId: 'c', agentId: 'c' });
  const s2 = sessions.create({ sessionId: 's2', projectId: 'a', userId: 'b:c', agentId: 'b:c' });
  sessions.setState(s1.sessionId, 'user', 'k', 'u1');
  sessions.setState(s2.sessionId, 'user', 'k', 'u2');
  sessions.setState(s1.sessionId, 'agent', 'k', 'ag1');
  sessions.setState(s2.sessionId, 'agent', 'k', 'ag2');
  assert.equal(sessions.getState(s1.sessionId, 'user')['k'], 'u1');
  assert.equal(sessions.getState(s2.sessionId, 'user')['k'], 'u2');
  assert.equal(sessions.getState(s1.sessionId, 'agent')['k'], 'ag1');
  assert.equal(sessions.getState(s2.sessionId, 'agent')['k'], 'ag2');
  assert.equal(sessions.getMergedState(s1.sessionId)['k'], 'ag1');
  assert.equal(sessions.getMergedState(s2.sessionId)['k'], 'ag2');

  const s3 = sessions.create({ sessionId: 's3', projectId: 'p3', userId: 'u3', agentId: 'ag3' });
  sessions.setState(s3.sessionId, 'user', 'k', 'u3');
  assert.equal(sessions.getState(s1.sessionId, 'user')['k'], undefined);

  sessions.appendMessage(s1.sessionId, { role: 'user', content: 'm1' });
  sessions.appendMessage(s1.sessionId, { role: 'user', content: 'm2' });
  sessions.appendMessage(s1.sessionId, { role: 'user', content: 'm3' });
  assert.deepEqual(
    sessions.get(s1.sessionId)?.messages.map((m) => m.content),
    ['m2', 'm3'],
  );
  assert.throws(() => sessions.delete(s1.sessionId, { projectId: 'wrong' }), AuthorizationError);
  assert.equal(sessions.delete(s1.sessionId, { projectId: 'a:b', userId: 'c' }), true);

  // Memory: scope-mismatch rejection, preserved createdAt, whitespace update rejection, NaN importance
  const memory = new InMemoryScopedMemoryStore();
  const createdMem = await memory.ingest(
    { id: 'm1', scope: 'project', content: 'initial', importance: Number.NaN },
    { projectId: 'p1', userId: 'u1' },
  );
  assert.equal(createdMem.importance, 0.5);
  await new Promise((r) => setTimeout(r, 5));
  const updatedMem = await memory.ingest(
    { id: 'm1', scope: 'project', content: 'revised', importance: 0.9 },
    { projectId: 'p1', userId: 'u1' },
  );
  assert.equal(updatedMem.createdAt, createdMem.createdAt);
  await assert.rejects(
    () => memory.ingest({ id: 'm1', scope: 'user', content: 're-scope' }, { projectId: 'p1', userId: 'u1' }),
    (err: unknown) => err instanceof ValidationError && err.code === 'MEMORY_SCOPE_MISMATCH',
  );
  await assert.rejects(
    () => memory.update('m1', { content: '   ' }, { projectId: 'p1', userId: 'u1' }),
    (err: unknown) => err instanceof ValidationError && err.code === 'MEMORY_CONTENT_EMPTY',
  );
  const nanPatched = await memory.update('m1', { importance: Number.NaN }, { projectId: 'p1', userId: 'u1' });
  assert.equal(nanPatched.importance, 0.9);

  // Artifacts: owner-only update even when sharedWithUser: true, plus artifact/version caps
  const artifacts = new InMemoryAgentArtifactStore({ maxArtifacts: 2, maxVersionsPerArtifact: 2 });
  await artifacts.create({
    id: 'art-1',
    name: 'notes.txt',
    mimeType: 'text/plain',
    data: 'v1',
    projectId: 'p1',
    ownerId: 'owner',
    sharedWithUser: true,
  });
  await assert.rejects(
    () => artifacts.update('art-1', { data: 'hijack' }, { projectId: 'p1', actorId: 'other' }),
    AuthorizationError,
  );
  await artifacts.update('art-1', { data: 'v2' }, { projectId: 'p1', actorId: 'owner' });
  await artifacts.update('art-1', { data: 'v3' }, { projectId: 'p1', actorId: 'owner' });
  assert.deepEqual(
    (await artifacts.listVersions('art-1', { projectId: 'p1', actorId: 'owner' })).map((v) => v.version),
    [2, 3],
  );
  await artifacts.create({ id: 'art-2', name: 'b', mimeType: 'text/plain', data: 'b', projectId: 'p1', ownerId: 'owner' });
  await artifacts.create({ id: 'art-3', name: 'c', mimeType: 'text/plain', data: 'c', projectId: 'p1', ownerId: 'owner' });
  assert.equal(await artifacts.get('art-1', { projectId: 'p1', actorId: 'owner' }), undefined);

  // Agents: reject non-function handler / non-plain metadata, freeze registered definition
  const registry = new AgentRegistry();
  assert.throws(
    () =>
      registry.registerFromJson(
        JSON.stringify({ id: 'bad-h', name: 'Bad', role: 'r', allowedTools: [], handler: 'not-a-fn' }),
      ),
    (err: unknown) => err instanceof ValidationError && err.code === 'AGENT_DEFINITION_INVALID',
  );
  assert.equal(
    validateAgentDefinition({ id: 'bad-m', name: 'Bad', role: 'r', allowedTools: [], metadata: 'nope' }).valid,
    false,
  );
  const inputTools = ['read'];
  registry.register({
    id: 'frozen-agent',
    name: 'Frozen',
    role: 'helper',
    allowedTools: inputTools,
    metadata: { nested: { ok: true } },
  });
  inputTools.push('write');
  const def = registry.get('frozen-agent')!;
  assert.deepEqual(def.allowedTools, ['read']);
  assert.throws(() => (def.allowedTools as string[]).push('*'), TypeError);
  assert.throws(() => ((def.metadata as Record<string, Record<string, unknown>>)['nested']!['ok'] = false), TypeError);

  // Context: NaN / Infinity / negative guards
  const cache = new ContextCache();
  const ctx = new ContextManager({ cache });
  const emptyRes = await ctx.assemble(
    [
      { id: 'i1', kind: 'custom', content: 'hello world', priority: 10, tokens: Number.NaN },
      { id: 'i2', kind: 'custom', content: 'hello world', priority: 5, tokens: -50 },
    ],
    { maxTokens: 10, cacheKey: 'nan-ttl', cacheTtlMs: Number.NaN },
  );
  assert.equal(emptyRes.items.length, 2);
  assert.ok(Number.isFinite(emptyRes.totalTokens) && emptyRes.totalTokens > 0);
  assert.equal(cache.get('nan-ttl'), undefined);
  const nanBudget = await ctx.assemble(
    [{ id: 'i3', kind: 'custom', content: 'drop', priority: 1 }],
    { maxTokens: Number.NaN },
  );
  assert.equal(nanBudget.budgetTokens, 0);
  assert.equal(nanBudget.items.length, 0);

  // Operations: monotonic recorder indices after eviction, evaluator NaN guards, interop endpoint validation
  const recorder = new AgentRecorder({ maxEntries: 10 });
  const plugin = recorder.createPlugin();
  for (let i = 0; i < 12; i++) {
    plugin.onEvent?.({
      id: `e-${i}`,
      sessionId: 's1',
      projectId: 'p1',
      agentId: 'a1',
      type: 'user_message',
      timestamp: new Date().toISOString(),
    });
  }
  const indices = recorder.getTrace().entries.map((e) => e.index);
  assert.deepEqual(indices, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  recorder.clear();
  plugin.onEvent?.({
    id: 'e-reset',
    sessionId: 's1',
    projectId: 'p1',
    agentId: 'a1',
    type: 'user_message',
    timestamp: new Date().toISOString(),
  });
  assert.equal(recorder.getTrace().entries[0]?.index, 0);

  const evaluator = new AgentEvaluator();
  const evalReport = evaluator.evaluate(
    {
      id: 'ds1',
      name: 'NaN Guard',
      cases: [
        {
          id: 'c1',
          description: 'handles invalid weight and score',
          actualOutput: 'ok',
          criteria: [
            { name: 'bad-score', weight: 1, evaluate: () => ({ passed: false, score: Number.NaN, reason: 'nan' }) },
            { name: 'bad-weight', weight: -5, evaluate: () => ({ passed: true, score: 1, reason: 'neg' }) },
          ],
        },
      ],
    },
    { passThreshold: Number.NaN },
  );
  assert.equal(evalReport.averageScore, 0);
  assert.equal(evalReport.passedCases, 0);

  const interop = new AgentInteropRegistry();
  for (const badEndpoint of ['javascript:alert(1)', 'file:///tmp/x', 'not a url']) {
    assert.throws(
      () =>
        interop.registerCard({
          id: 'card-bad',
          name: 'Bad',
          version: '1.0.0',
          description: 'Bad',
          capabilities: [],
          protocol: 'a2a',
          endpoint: badEndpoint,
        }),
      (err: unknown) => err instanceof ValidationError && err.code === 'AGENT_CARD_ENDPOINT_INVALID',
    );
  }
  interop.registerCard({
    id: 'card-ok',
    name: 'Ok',
    version: '1.0.0',
    description: 'Ok',
    capabilities: [],
    protocol: 'a2a',
    endpoint: 'https://agents.example.com/a2a',
  });
  assert.equal(interop.listCards().length, 1);

  // Planning: duplicate id rejection, plan/revision/trace caps with monotonic trace indices
  const planner = new PlanningEngine({ maxPlans: 2, maxTraceEntries: 2, maxRevisions: 2 });
  planner.createPlan({ id: 'p-fixed', projectId: 'p1', objective: 'One', tasks: [{ id: 't1', title: 'T1' }] });
  assert.throws(
    () => planner.createPlan({ id: 'p-fixed', projectId: 'p2', objective: 'Dup', tasks: [] }),
    (err: unknown) => err instanceof ValidationError && err.code === 'PLAN_ALREADY_EXISTS',
  );
  planner.recordThoughtActionObservation('p-fixed', { thought: 't0' });
  planner.recordThoughtActionObservation('p-fixed', { thought: 't1' });
  planner.recordThoughtActionObservation('p-fixed', { thought: 't2' });
  assert.deepEqual(
    planner.getPlan('p-fixed')?.trace.map((s) => s.index),
    [1, 2],
  );
  planner.revisePlan('p-fixed', { reason: 'r2' });
  planner.revisePlan('p-fixed', { reason: 'r3' });
  assert.deepEqual(
    planner.getPlan('p-fixed')?.revisions.map((r) => r.version),
    [2, 3],
  );
  planner.createPlan({ id: 'p-2', projectId: 'p1', objective: 'Two', tasks: [] });
  planner.createPlan({ id: 'p-3', projectId: 'p1', objective: 'Three', tasks: [] });
  assert.equal(planner.getPlan('p-fixed'), undefined);
});


