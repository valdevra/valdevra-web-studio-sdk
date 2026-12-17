import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AiRegistry,
  ContractTestAiProvider,
  InMemoryMemoryStore,
  ToolBroker,
} from '../src/index.ts';
import { AuthorizationEngine, AuthorizationError } from '@valdevra/security';

describe('@valdevra/ai', () => {
  it('supports model discovery, streaming, usage metrics, InMemoryMemoryStore, and ToolBroker approval gating', async () => {
    const registry = new AiRegistry();
    registry.register(new ContractTestAiProvider(), { setAsDefault: true });

    const models = registry.discoverModels();
    assert.equal(models[0]?.supportsStreaming, true);

    const reply = await registry.get().complete({
      messages: [{ role: 'user', content: 'Analyze workspace DAG' }],
    });
    assert.match(reply.content, /Analyze workspace DAG/);
    assert.ok(reply.usage.totalTokens > 0);

    let streamed = '';
    let gotFinalUsage = false;
    for await (const chunk of registry.get().streamComplete({
      messages: [{ role: 'user', content: 'Hello streaming' }],
    })) {
      streamed += chunk.delta;
      if (chunk.done && chunk.usage) gotFinalUsage = true;
    }
    assert.match(streamed, /Hello streaming/);
    assert.equal(gotFinalUsage, true);

    const mem = new InMemoryMemoryStore();
    await mem.set('project', 'summary', { files: 12 });
    assert.deepEqual((await mem.get('project', 'summary'))?.value, { files: 12 });

    const auth = new AuthorizationEngine();
    const broker = new ToolBroker(auth);
    broker.registerTool({
      name: 'write-file',
      description: 'Writes a file',
      requiresApproval: true,
      execute: (input: { path: string }) => `wrote:${input.path}`,
    });

    const viewer = { id: 'v1', kind: 'user' as const, roles: ['viewer'] };
    const agent = { id: 'ag1', kind: 'agent' as const, roles: ['agent'] };

    await assert.rejects(
      () => broker.invoke({ toolName: 'write-file', projectId: 'p1', principal: viewer, args: { path: 'a.ts' } }),
      AuthorizationError,
    );
    await assert.rejects(
      () =>
        broker.invoke({
          toolName: 'write-file',
          projectId: 'p1',
          principal: agent,
          args: { path: 'a.ts' },
          approve: () => false,
        }),
      AuthorizationError,
    );

    const res = await broker.invoke({
      toolName: 'write-file',
      projectId: 'p1',
      principal: agent,
      args: { path: 'a.ts' },
      approve: () => true,
    });
    assert.equal(res, 'wrote:a.ts');
    assert.equal(broker.getHistory('p1').length, 3);
    assert.equal(broker.getHistory('p1')[2]?.status, 'completed');
  });

  it('supports deterministic tool-call simulation, provider unregister, intelligence summary, and execution history store', async () => {
    const {
      DefaultProjectIntelligenceProvider,
      InMemoryExecutionHistoryStore,
    } = await import('../src/index.ts');

    const registry = new AiRegistry();
    registry.register(new ContractTestAiProvider(), { setAsDefault: true });

    const callReply = await registry.get().complete({
      messages: [{ role: 'user', content: '/tool inspect {"path":"src/index.ts"}' }],
      tools: [{ name: 'inspect', description: 'Inspect a file' }],
    });
    assert.equal(callReply.finishReason, 'tool_call');
    assert.equal(callReply.toolCalls?.[0]?.name, 'inspect');
    assert.deepEqual(callReply.toolCalls?.[0]?.arguments, { path: 'src/index.ts' });

    assert.equal(registry.unregister('contract-test-ai'), true);
    assert.throws(() => registry.get());

    const intel = new DefaultProjectIntelligenceProvider();
    const summary = await intel.summarizeProject(
      {
        id: 'prj_1',
        name: 'Shop',
        slug: 'shop',
        framework: 'nextjs',
        version: '0.1.0',
        rootPath: 'projects/prj_1',
        status: 'active',
        capabilities: ['commerce:catalog'],
        tags: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      ['src/a.ts', 'src/b.ts', 'README.md'],
    );
    assert.equal(summary.fileCount, 3);
    assert.match(summary.summary, /\.ts \(2\)/);

    const history = new InMemoryExecutionHistoryStore({ maxEntries: 2 });
    assert.equal(history.isDurableAcrossRestarts, false);
    for (let i = 0; i < 3; i++) {
      await history.record({
        id: `h_${i}`,
        projectId: 'prj_1',
        actorId: 'ag1',
        kind: 'task',
        name: `step-${i}`,
        status: 'completed',
        durationMs: 1,
        timestamp: '2026-01-01T00:00:00.000Z',
      });
    }
    const items = await history.list({ projectId: 'prj_1' });
    assert.equal(items.length, 2);
    assert.equal(items[0]?.name, 'step-1');
  });
});
