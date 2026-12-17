import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  ApiRouter,
  ArtifactRegistry,
  AuthenticationError,
  AuthorizationEngine,
  AuthorizationError,
  BlueprintEngine,
  BuildEngine,
  CapabilityRegistry,
  ConfigurationEngine,
  DeploymentEngine,
  DependencyError,
  EnvironmentManager,
  EventBus,
  FrameworkRegistry,
  GeneratorEngine,
  InMemoryCredentialAuthProvider,
  InMemoryDatabaseAdapter,
  InMemoryExecutionHistoryStore,
  InMemoryMemoryStore,
  InMemorySecretProvider,
  InMemoryStorageAdapter,
  LifecycleManager,
  MemoryLogTransport,
  NextJsAdapter,
  NodeJsAdapter,
  OperationalError,
  PluginHost,
  ProjectFilesystem,
  ProjectManager,
  ReactViteAdapter,
  RuntimeManager,
  SandboxManager,
  ServiceRegistry,
  SessionManager,
  StructuredLogger,
  TechnologyDetector,
  ToolBroker,
  ValdevraError,
  ValidationError,
  WorkflowEngine,
  createCancellationToken,
  createDefaultLanguageRegistry,
  createDefaultPackageManagerRegistry,
  createSecretRef,
  createServiceToken,
  createStudioWorkspace,
  createSystemPrincipal,
  createTimestamp,
  deepFreeze,
  deepMerge,
  defineConfigSchema,
  hashSecretAsync,
  inspectPackageCompatibility,
  redactObject,
  renderTemplateString,
  retryWithBackoff,
  safeJsonParse,
  safeJsonStringify,
  satisfiesRange,
  timingSafeEqual,
  verifySecretAsync,
  type SecurityPrincipal,
} from '@valdevra/valdevra-web-studio-sdk';
import { NodeStorageAdapter } from '@valdevra/infrastructure/node';

function streamFromChunks(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('Audit Regression Suite — Security & Isolation', () => {
  it('freezes system, session, sandbox, plugin, and tool principals to prevent escalation', async () => {
    const auth = new AuthorizationEngine();
    const sys = createSystemPrincipal('sys-freeze-test');
    assert.ok(Object.isFrozen(sys));
    assert.ok(Object.isFrozen(sys.roles));
    assert.throws(() => {
      (sys.roles as string[]).push('viewer');
    }, TypeError);

    const sessions = new SessionManager();
    const session = sessions.createSession({
      id: 'usr_viewer',
      displayName: 'Viewer',
      kind: 'user',
      roles: ['viewer'],
      projectScopes: ['prj_a'],
    });
    const sessPrincipal = sessions.toPrincipal(session.subject);
    assert.ok(Object.isFrozen(sessPrincipal));
    assert.ok(Object.isFrozen(sessPrincipal.roles));
    assert.ok(Object.isFrozen(sessPrincipal.projectScopes));
    assert.throws(() => {
      (sessPrincipal.roles as string[]).push('admin');
    }, TypeError);
    assert.ok(Object.isFrozen(sessions.resolvePrincipal(session.token)));

    const sandbox = new SandboxManager(auth);
    const sbReport = await sandbox.run(
      {
        projectId: 'prj_a',
        timeoutMs: 1000,
        maxOutputBytes: 1024,
        allowedPermissions: ['file:read', 'file:*'],
        allowNetwork: false,
      },
      sys,
      (scoped, ctx) => {
        assert.ok(Object.isFrozen(scoped));
        assert.ok(Object.isFrozen(ctx));
        assert.deepEqual(scoped.explicitPermissions, ['file:read']);
        assert.throws(() => {
          (scoped.roles as string[]).push('admin');
        }, TypeError);
        assert.throws(() => {
          (scoped.explicitPermissions as string[]).push('deployment:deploy');
        }, TypeError);
        return 'ok';
      },
    );
    assert.equal(sbReport.ok, true);

    const plugins = new PluginHost({ authorization: auth });
    plugins.register({
      id: 'mutator-plugin',
      name: 'Mutator',
      version: '1.0.0',
      permissions: ['file:read'],
      execute: (_input, ctx) => {
        assert.ok(Object.isFrozen(ctx));
        assert.ok(Object.isFrozen(ctx.pluginPrincipal));
        assert.throws(() => {
          (ctx.pluginPrincipal.roles as string[]).push('admin');
        }, TypeError);
        return 'blocked';
      },
    });
    await plugins.install('prj_a', 'mutator-plugin', sys);
    const pluginRes = await plugins.execute('prj_a', 'mutator-plugin', {}, sys);
    assert.equal(pluginRes.ok, true);

    const tools = new ToolBroker(auth);
    const caller: SecurityPrincipal = {
      id: 'agent_1',
      kind: 'agent',
      roles: ['agent'],
      projectScopes: ['prj_a'],
    };
    tools.registerTool({
      name: 'mutate-check',
      description: 'Checks principal immutability',
      requiresApproval: false,
      execute: (_args, ctx) => {
        assert.ok(Object.isFrozen(ctx));
        assert.ok(Object.isFrozen(ctx.principal));
        assert.throws(() => {
          (ctx.principal.roles as string[]).push('admin');
        }, TypeError);
        return 'safe';
      },
    });
    assert.equal(
      await tools.invoke({ toolName: 'mutate-check', projectId: 'prj_a', principal: caller, args: {} }),
      'safe',
    );
    assert.deepEqual(caller.roles, ['agent']);
  });

  it('does not retain one-shot creator principal on ProjectFilesystem and enforces ProjectManager RBAC & bounds', async () => {
    const auth = new AuthorizationEngine();
    const storage = new InMemoryStorageAdapter();
    const admin: SecurityPrincipal = { id: 'usr_admin', kind: 'user', roles: ['admin'] };
    const viewerA: SecurityPrincipal = {
      id: 'usr_viewer_a',
      kind: 'user',
      roles: ['viewer'],
      projectScopes: ['prj_one'],
    };
    const pm = new ProjectManager({ storage, authorization: auth });

    await assert.rejects(
      () => pm.create({ id: '../escape', name: 'Bad ID' }, { principal: admin }),
      ValidationError,
    );
    await assert.rejects(
      () => pm.create({ id: 'a..b', name: 'DotDot ID' }, { principal: admin }),
      ValidationError,
    );
    assert.throws(
      () =>
        pm.register(
          {
            id: 'prj_reg',
            name: 'Mismatch',
            slug: 'mismatch',
            framework: 'react-vite',
            version: '1.0.0',
            status: 'active',
            rootPath: 'projects/other',
            capabilities: [],
            tags: [],
            createdAt: createTimestamp(),
            updatedAt: createTimestamp(),
          },
          { principal: admin },
        ),
      (err: unknown) => err instanceof ValidationError && err.code === 'INVALID_PROJECT_ROOT',
    );

    // Partial write rollback when initialFiles contains an invalid path or non-string value
    await assert.rejects(
      () =>
        pm.create(
          {
            id: 'prj_rollback',
            name: 'Rollback',
            initialFiles: {
              'src/good.ts': 'export const ok = 1;',
              '../evil.ts': 'bad',
            },
          },
          { principal: admin },
        ),
      ValidationError,
    );
    assert.equal(await storage.exists('projects/prj_rollback/src/good.ts'), false);
    assert.equal(pm.get('prj_rollback', { principal: admin }), undefined);

    const p1 = await pm.create(
      {
        id: 'prj_one',
        name: 'Project One',
        framework: 'react-vite',
        projectType: 'web-app',
        languages: ['typescript', 'css'],
        initialFiles: { 'src/index.ts': 'export const a = 1;' },
      },
      { principal: admin },
    );
    await pm.create({ id: 'prj_two', name: 'Project Two' }, { principal: admin });

    // Cached filesystem must fail closed without a caller principal
    const projectFs = pm.getFilesystem(p1.id);
    await projectFs.createDirectory('src/nested', { principal: admin });
    await assert.rejects(() => projectFs.readText('src/index.ts'), AuthorizationError);
    assert.equal(await projectFs.readText('src/index.ts', { principal: viewerA }), 'export const a = 1;');

    // validate() enforces read authorization
    await assert.rejects(() => pm.validate(p1.id), AuthorizationError);
    const val = await pm.validate(p1.id, { principal: viewerA });
    assert.equal(val.valid, true);

    // list() fails closed without principal and filters by projectScopes
    assert.throws(() => pm.list(), AuthorizationError);
    assert.deepEqual(
      pm.list({ principal: viewerA }).map((p) => p.id),
      ['prj_one'],
    );
    assert.equal(pm.list({ principal: admin }).length, 2);

    // clone() & importProject() preserve languages & projectType; update() updates technology.framework
    const cloned = await pm.clone(p1.id, 'Project One Clone', { principal: admin });
    assert.deepEqual(cloned.languages, ['typescript', 'css']);
    assert.equal(cloned.projectType, 'web-app');

    const bundle = await pm.exportProject(p1.id, { principal: admin });
    const imported = await pm.importProject(bundle, { principal: admin, overrideId: 'prj_imp' });
    assert.deepEqual(imported.languages, ['typescript', 'css']);
    assert.equal(imported.projectType, 'web-app');

    const updated = await pm.update(p1.id, { framework: 'nextjs' }, { principal: admin });
    assert.equal(updated.framework, 'nextjs');
    assert.equal(updated.technology?.framework, 'nextjs');

    // delete() clears nested .keep markers as well
    await pm.delete(p1.id, { principal: admin });
    assert.equal(await storage.exists('projects/prj_one/src/nested/.keep'), false);
  });

  it('forwards principal & cancellation in BlueprintEngine and checks project:update before CapabilityRegistry hooks', async () => {
    const auth = new AuthorizationEngine();
    const admin: SecurityPrincipal = { id: 'usr_admin', kind: 'user', roles: ['admin'] };
    const viewer: SecurityPrincipal = { id: 'usr_viewer', kind: 'user', roles: ['viewer'] };
    const pm = new ProjectManager({
      storage: new InMemoryStorageAdapter(),
      authorization: auth,
    });
    const proj = await pm.create({ id: 'prj_bp', name: 'BP App', framework: 'react-vite' }, { principal: admin });

    let installHookCalls = 0;
    let disableHookCalls = 0;
    const caps = new CapabilityRegistry();
    caps.register({
      id: 'core:telemetry',
      name: 'Telemetry',
      version: '1.0.0',
      description: 'Telemetry',
      onInstall: () => {
        installHookCalls += 1;
      },
      onDeactivate: () => {
        disableHookCalls += 1;
      },
    });
    caps.register({
      id: 'security:rbac',
      name: 'RBAC',
      version: '1.0.0',
      description: 'RBAC',
    });
    caps.register({
      id: 'node-only',
      name: 'Node Only',
      version: '1.0.0',
      description: 'Only nodejs',
      compatibleFrameworks: ['nodejs'],
    });

    // Unauthorized viewer cannot trigger onInstall hook
    await assert.rejects(
      () => caps.enableForProject(pm, proj.id, ['core:telemetry'], { principal: viewer }),
      AuthorizationError,
    );
    assert.equal(installHookCalls, 0);

    // BlueprintEngine forwards viewer principal instead of escalating
    const blueprints = new BlueprintEngine();
    const generator = new GeneratorEngine();
    await assert.rejects(
      () =>
        blueprints.applyToProject('api-service', proj.id, {
          projectManager: pm,
          capabilityRegistry: caps,
          generator,
          principal: viewer,
        }),
      AuthorizationError,
    );
    assert.equal(installHookCalls, 0);

    // Pre-cancelled token aborts blueprint apply cleanly
    const token = createCancellationToken();
    token.cancel('stop');
    await assert.rejects(
      () =>
        blueprints.applyToProject(
          'api-service',
          proj.id,
          { projectManager: pm, capabilityRegistry: caps, generator, principal: admin },
          {},
          { token },
        ),
    );

    // Incompatible framework checked before installing earlier capability in batch
    await assert.rejects(
      () => caps.enableForProject(pm, proj.id, ['core:telemetry', 'node-only'], { principal: admin }),
    );
    assert.equal(installHookCalls, 0);

    // Disabling an already-disabled capability is a no-op (no hook)
    await caps.disableForProject(pm, proj.id, 'core:telemetry', { principal: admin });
    assert.equal(disableHookCalls, 0);

    // configureForProject strips forbidden keys
    const polluted = JSON.parse('{"__proto__":{"pwn":true},"sample":42}') as Record<string, unknown>;
    const cfg = caps.configureForProject(proj.id, 'core:telemetry', polluted);
    assert.equal(({} as Record<string, unknown>)['pwn'], undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(cfg, '__proto__'), false);
    assert.equal(cfg['sample'], 42);
  });

  it('blocks root key "." and symlink escapes (including dangling symlinks) in NodeStorageAdapter', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'valdevra-node-store-'));
    const rootDir = path.join(tmpBase, 'root');
    const outsideFile = path.join(tmpBase, 'outside.txt');
    const outsideMissing = path.join(tmpBase, 'outside-new.txt');
    await fs.mkdir(rootDir, { recursive: true });
    await fs.writeFile(outsideFile, 'outside-secret-data', 'utf8');

    try {
      const adapter = new NodeStorageAdapter(rootDir);
      await assert.rejects(() => adapter.get('.'), ValidationError);
      await assert.rejects(() => adapter.put('.', new Uint8Array([1])), ValidationError);

      await fs.symlink(outsideFile, path.join(rootDir, 'escape-link'));
      await fs.symlink(outsideMissing, path.join(rootDir, 'dangling-link'));

      await assert.rejects(
        () => adapter.get('escape-link'),
        (err: unknown) => err instanceof ValidationError && err.code === 'SYMLINK_ESCAPE',
      );
      await assert.rejects(
        () => adapter.exists('escape-link'),
        (err: unknown) => err instanceof ValidationError && err.code === 'SYMLINK_ESCAPE',
      );
      await assert.rejects(
        () => adapter.put('dangling-link', new Uint8Array([65])),
        (err: unknown) => err instanceof ValidationError && err.code === 'SYMLINK_ESCAPE',
      );
      await assert.rejects(() => fs.stat(outsideMissing));
    } finally {
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it('rejects traversal segments in ArtifactRegistry.publish', async () => {
    const registry = new ArtifactRegistry(new InMemoryStorageAdapter());
    for (const bad of [
      { projectId: '../p', version: '1.0.0', fileName: 'out.json' },
      { projectId: 'p1', version: '1.0.0/../../x', fileName: 'out.json' },
      { projectId: 'p1', version: '1.0.0', fileName: '..\\evil.json' },
      { projectId: 'p1', version: '1.0.0', fileName: 'a\0b.json' },
    ]) {
      await assert.rejects(
        () => registry.publish({ ...bad, kind: 'bundle', content: '{}' }),
        (err: unknown) => err instanceof ValidationError && err.code === 'INVALID_ARTIFACT_PATH',
      );
    }
  });

  it('redacts error payloads, schema secret:true fields, circular/shared graphs, and strips forbidden keys', () => {
    const transport = new MemoryLogTransport(20);
    const logger = new StructuredLogger({ level: 'error', transports: [transport] });
    const err = new ValdevraError('upstream failed', {
      code: 'UPSTREAM',
      metadata: { apiKey: 'fixture-key-999', safe: 'visible' },
    });
    logger.error('request failed', err);
    const logged = transport.getRecords()[0]!;
    const serializedErr = JSON.stringify(logged.error);
    assert.equal(serializedErr.includes('fixture-key-999'), false);
    assert.equal(serializedErr.includes('visible'), true);

    const schema = defineConfigSchema({
      schemaVersion: '1.0.0',
      defaults: {
        webhookDsn: 'https://fixture-custom-dsn.invalid/hook',
        refField: createSecretRef('MY_SECRET', 'memory'),
        publicName: 'valdevra',
      },
      fields: {
        webhookDsn: { type: 'string', secret: true },
        refField: { type: 'string', secret: true },
        publicName: { type: 'string' },
      },
    });
    const engine = new ConfigurationEngine({
      category: 'sdk',
      environment: 'development',
      schema,
      secretProvider: new InMemorySecretProvider({ MY_SECRET: 'fixture-resolved-value' }),
    });
    const safeText = engine.serializeSafe(0);
    assert.equal(safeText.includes('fixture-custom-dsn'), false);
    assert.equal(safeText.includes('fixture-resolved-value'), false);
    assert.equal(safeText.includes('[REDACTED]'), true);
    assert.equal(safeText.includes('valdevra'), true);

    const parsed = safeJsonParse<Record<string, unknown>>(
      '{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"ok":true}',
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, '__proto__'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, 'constructor'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(parsed.value, 'prototype'), false);
      assert.equal(parsed.value['ok'], true);
    }

    const shared = { label: 'same', password: 'fixture-password' };
    const graph: Record<string, unknown> = {
      first: shared,
      second: shared,
      list: [{ token: 'fixture-tok' }, { safe: 'yes' }],
    };
    graph['self'] = graph;
    const redacted = redactObject(graph);
    assert.deepEqual((redacted['first'] as Record<string, unknown>)['label'], 'same');
    assert.deepEqual((redacted['second'] as Record<string, unknown>)['label'], 'same');
    assert.equal((redacted['first'] as Record<string, unknown>)['password'], '[REDACTED]');
    assert.equal(redacted['self'], '[Circular]');
    assert.equal(
      ((redacted['list'] as Array<Record<string, unknown>>)[0] ?? {})['token'],
      '[REDACTED]',
    );

    const dagJson = safeJsonStringify({ a: { x: 1 }, b: shared, c: shared });
    assert.equal(dagJson.ok, true);
    if (dagJson.ok) {
      assert.equal(dagJson.value.includes('[Circular]'), false);
    }
  });

  it('issues 256-bit random session tokens, preserves nowMs, bounds revocations, and supports PBKDF2-SHA256', async () => {
    const sessions = new SessionManager({ maxRetainedRevoked: 2 });
    const subject = { id: 'u1', displayName: 'User 1', kind: 'user' as const, roles: ['viewer'] };
    const s1 = sessions.createSession(subject, 'direct', 1000, 10_000);
    assert.match(s1.token, /^[0-9a-f]{64}$/);
    const s2 = sessions.refreshSession(s1.token, 2000, 10_500);
    assert.equal(s2.expiresAt, new Date(12_500).toISOString());

    const s3 = sessions.createSession(subject);
    const s4 = sessions.createSession(subject);
    sessions.revokeSession(s2.sessionId);
    sessions.revokeSession(s3.sessionId);
    sessions.revokeSession(s4.sessionId);
    // s1 should have been evicted from the revoked retention window (size 2)
    assert.throws(
      () => sessions.verifySessionToken(s1.token, 10_600),
      (err: unknown) => err instanceof AuthenticationError && err.code === 'INVALID_AUTH_TOKEN',
    );
    assert.throws(
      () => sessions.verifySessionToken(s4.token),
      (err: unknown) => err instanceof AuthenticationError && err.code === 'SESSION_REVOKED',
    );

    assert.equal(timingSafeEqual('abc', 'abc'), true);
    assert.equal(timingSafeEqual('abc', 'abd'), false);
    assert.equal(timingSafeEqual('abc', 'ab'), false);

    const digest = await hashSecretAsync('fixture-passphrase', 10_000);
    assert.equal(await verifySecretAsync('fixture-passphrase', digest), true);
    assert.equal(await verifySecretAsync('wrong-passphrase', digest), false);

    const creds = new InMemoryCredentialAuthProvider();
    await creds.registerAccountAsync('alice@example.com', 'fixture-passphrase', subject, 10_000);
    const authed = await creds.authenticate({
      identifier: 'alice@example.com',
      secret: 'fixture-passphrase',
    });
    assert.equal(authed.id, 'u1');

    await assert.rejects(
      () => creds.authenticate({ identifier: 'alice@example.com', secret: 'wrong' }),
      (err: unknown) => err instanceof AuthenticationError && err.code === 'INVALID_CREDENTIALS',
    );
    await assert.rejects(
      () => creds.authenticate({ identifier: 'nobody@example.com', secret: 'wrong' }),
      (err: unknown) => err instanceof AuthenticationError && err.code === 'INVALID_CREDENTIALS',
    );
  });

  it('hardens ApiRouter path decoding, auth scheme, response detection, and error redaction', async () => {
    const auth = new AuthorizationEngine();
    const sessions = new SessionManager();
    const router = new ApiRouter({ authorization: auth, sessions });
    const sess = sessions.createSession({
      id: 'u_dev',
      displayName: 'Dev',
      kind: 'user',
      roles: ['developer'],
    });

    router.register({
      id: 'item',
      method: 'GET',
      path: '/items/:id',
      handler: (req) => ({ id: req.params['id'] }),
    });
    router.register({
      id: 'protected',
      method: 'GET',
      path: '/me',
      requireAuth: true,
      handler: (req) => ({ actor: req.principal?.id }),
    });
    router.register({
      id: 'status-payload',
      method: 'GET',
      path: '/health',
      handler: (): unknown => ({ status: 'ok', body: 'alive', headers: {} }),
    });
    router.register({
      id: 'boom-500',
      method: 'GET',
      path: '/boom',
      handler: () => {
        throw new Error('internal-db-dsn-fixture');
      },
    });
    router.register({
      id: 'boom-val',
      method: 'GET',
      path: '/bad',
      handler: () => {
        throw new ValidationError('invalid input', {
          code: 'INVALID_INPUT',
          metadata: { apiKey: 'fixture-leak-key' },
        });
      },
    });

    const malformed = await router.dispatch({ method: 'GET', path: '/items/%E0%A4%A' });
    assert.equal(malformed.status, 400);

    const basic = await router.dispatch({
      method: 'GET',
      path: '/me',
      headers: { Authorization: 'Basic dXNlcjpwYXNz' },
    });
    assert.equal(basic.status, 401);

    const lowerBearer = await router.dispatch({
      method: 'GET',
      path: '/me',
      headers: { authorization: `bearer ${sess.token}` },
    });
    assert.equal(lowerBearer.status, 200);

    const health = await router.dispatch({ method: 'GET', path: '/health' });
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { status: 'ok', body: 'alive', headers: {} });

    const internal = await router.dispatch({ method: 'GET', path: '/boom' });
    assert.equal(internal.status, 500);
    const internalStr = JSON.stringify(internal.body);
    assert.equal(internalStr.includes('internal-db-dsn-fixture'), false);

    const bad = await router.dispatch({ method: 'GET', path: '/bad' });
    assert.equal(bad.status, 400);
    assert.equal(JSON.stringify(bad.body).includes('fixture-leak-key'), false);

    // AuthorizationEngine rejects empty projectId for scoped principals & malformed 3-part permissions
    const scoped: SecurityPrincipal = {
      id: 'u_scoped',
      kind: 'user',
      roles: [],
      explicitPermissions: ['file:read:extra', 'file:read'],
      projectScopes: ['prj_a'],
    };
    assert.equal(
      auth.evaluate({ principal: scoped, scope: 'file', action: 'read', projectId: '' }).allowed,
      false,
    );
    const badPermOnly: SecurityPrincipal = {
      id: 'u_badperm',
      kind: 'user',
      roles: [],
      explicitPermissions: ['file:read:extra'],
    };
    assert.equal(
      auth.evaluate({ principal: badPermOnly, scope: 'file', action: 'read' }).allowed,
      false,
    );
  });

  it('hardens GeneratorEngine prototype lookup, validateTemplate, and rendered directory paths', async () => {
    assert.equal(renderTemplateString('{{constructor}} {{toString}} {{name}}', { name: 'ok' }), '  ok');

    const gen = new GeneratorEngine();
    for (const badPath of ['foo\\bar.ts', 'a\0b.ts', 'C:\\evil.ts', '../escape.ts', '/abs.ts']) {
      const res = gen.validateTemplate({
        id: 't-bad',
        name: 'Bad',
        version: '1.0.0',
        files: [{ path: badPath, content: '' }],
      });
      assert.equal(res.valid, false, `Expected invalid path: ${badPath}`);
    }

    gen.registerTemplate({
      id: 't-abs-dir',
      name: 'Abs Dir',
      version: '1.0.0',
      directories: ['{{dir}}'],
      files: [],
    });
    const projectFs = new ProjectFilesystem({
      storage: new InMemoryStorageAdapter(),
      projectId: 'p1',
      rootPath: 'projects/p1',
    });
    await assert.rejects(() => gen.plan('t-abs-dir', { dir: '/etc' }, projectFs), ValidationError);
  });
});

describe('Audit Regression Suite — Correctness & Reliability', () => {
  it('handles full-quota move, incremental stream quota, writeStream overwrite:false, DB limit:0 & serialized tx', async () => {
    const storage = new InMemoryStorageAdapter({ maxBytes: 10 });
    await storage.put('a.txt', new Uint8Array(10));
    await storage.move('a.txt', 'b.txt');
    assert.equal(await storage.exists('b.txt'), true);
    assert.equal(await storage.exists('a.txt'), false);

    await assert.rejects(
      () => storage.writeStream('c.txt', streamFromChunks(['12345', '67890'])),
      (err: unknown) => err instanceof OperationalError && err.code === 'STORAGE_QUOTA_EXCEEDED',
    );

    const projectFs = new ProjectFilesystem({
      storage: new InMemoryStorageAdapter(),
      projectId: 'p1',
      rootPath: 'projects/p1',
    });
    await projectFs.writeStream('file.txt', streamFromChunks(['v1']));
    await assert.rejects(
      () => projectFs.writeStream('file.txt', streamFromChunks(['v2']), { overwrite: false }),
      OperationalError,
    );

    const db = new InMemoryDatabaseAdapter();
    await db.connect();
    await db.insert('items', { name: 'one' });
    assert.deepEqual(await db.find({ collection: 'items', limit: 0 }), []);
    assert.deepEqual(
      await db.find({ collection: 'items', where: { constructor: Object } as Record<string, unknown> }),
      [],
    );

    // Concurrent transactions serialize rather than clobbering each other's snapshot
    const order: string[] = [];
    await Promise.all([
      db.runInTransaction(async () => {
        order.push('t1-start');
        await new Promise((r) => setTimeout(r, 20));
        await db.insert('items', { name: 'from-t1' });
        order.push('t1-end');
      }),
      db.runInTransaction(async () => {
        order.push('t2-start');
        await db.insert('items', { name: 'from-t2' });
        order.push('t2-end');
      }),
    ]);
    assert.deepEqual(order, ['t1-start', 't1-end', 't2-start', 't2-end']);
    assert.equal((await db.find({ collection: 'items' })).length, 3);
  });

  it('fixes DI captive scope & replacement, LifecycleManager dispose, EventBus filter isolation, and utilities', async () => {
    const registry = new ServiceRegistry();
    const scopedTok = createServiceToken<{ id: number }>('scoped');
    const singleTok = createServiceToken<{ id: number }>('single');
    registry.register(scopedTok, () => ({ id: 1 }), { lifetime: 'scoped' });
    registry.register(singleTok, (ctx) => ctx.resolve(scopedTok), { lifetime: 'singleton' });
    const scope = registry.createScope();
    assert.throws(() => scope.resolve(singleTok), DependencyError);

    const disposed: string[] = [];
    const repTok = createServiceToken<string>('rep');
    registry.register(repTok, () => 'v1', {
      lifetime: 'singleton',
      dispose: () => {
        disposed.push('v1');
      },
    });
    assert.equal(registry.resolve(repTok), 'v1');
    registry.register(repTok, () => 'v2', {
      lifetime: 'singleton',
      allowReplace: true,
      dispose: () => {
        disposed.push('v2');
      },
    });
    assert.equal(registry.resolve(repTok), 'v2');
    await registry.disposeAll();
    assert.deepEqual(disposed, ['v2']);

    const lifecycle = new LifecycleManager({
      onBeforeStop: () => {
        throw new Error('stop boom');
      },
    });
    let transitionCount = 0;
    lifecycle.onTransition(() => {
      transitionCount += 1;
    });
    await lifecycle.initialize();
    await lifecycle.start();
    await assert.rejects(() => lifecycle.dispose());
    const countAfterDispose = transitionCount;
    assert.ok(countAfterDispose > 0);

    const bus = new EventBus();
    let delivered = false;
    bus.on('evt', () => undefined, {
      filter: () => {
        throw new Error('filter boom');
      },
    });
    bus.on('evt', () => {
      delivered = true;
    });
    await bus.emit('evt', { ok: true });
    assert.equal(delivered, true);

    const token = createCancellationToken();
    setTimeout(() => token.cancel('abort-now'), 15);
    const start = Date.now();
    await assert.rejects(() =>
      retryWithBackoff(
        () => {
          throw new Error('fail');
        },
        { maxAttempts: 3, initialDelayMs: 2000, token },
      ),
    );
    assert.ok(Date.now() - start < 500);

    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic['self'] = cyclic;
    deepFreeze(cyclic);
    assert.ok(Object.isFrozen(cyclic));

    const srcArr = [{ nested: 1 }];
    const merged = deepMerge({ items: [] as Array<{ nested: number }> }, { items: srcArr });
    srcArr[0]!.nested = 99;
    assert.equal((merged.items as Array<{ nested: number }>)[0]!.nested, 1);

    assert.equal(satisfiesRange('2.3.0', '^1.2.0 || ^2.0.0'), true);
    assert.equal(satisfiesRange('3.0.0', '^1.2.0 || ^2.0.0'), false);
  });

  it('fixes runtime/history limit:0, deployment rollback/checkHealthAsync, BuildEngine principal, workflows, frameworks & workspace', async () => {
    const auth = new AuthorizationEngine();
    const sys = createSystemPrincipal('sys');
    const runtime = new RuntimeManager(auth);
    runtime.registerCommand('echo', () => 'hi');
    const proc = await runtime.startProcess({
      projectId: 'p1',
      name: 'Echo',
      target: 'node',
      command: 'echo',
      principal: sys,
    });
    assert.ok(runtime.getProcessLogs(proc.id).length > 0);
    assert.deepEqual(runtime.getProcessLogs(proc.id, 0), []);
    await runtime.stopProcess(proc.id, sys);

    const hist = new InMemoryExecutionHistoryStore();
    await hist.record({
      id: 'h1',
      projectId: 'p1',
      actorId: 'u1',
      kind: 'tool',
      name: 't',
      status: 'completed',
      durationMs: 1,
      timestamp: createTimestamp(),
    });
    assert.deepEqual(await hist.list({ limit: 0 }), []);

    const storage = new InMemoryStorageAdapter();
    const artifacts = new ArtifactRegistry(storage);
    const deployments = new DeploymentEngine({ authorization: auth, artifacts });
    let providerHealthChecked = false;
    deployments.registerProvider({
      id: 'edge',
      supportsRollback: true,
      deploy: async () => ({ url: 'https://example.invalid' }),
      checkHealth: async () => {
        providerHealthChecked = true;
        return { healthy: true, message: 'live-ok' };
      },
    });
    deployments.registerTarget({ id: 't1', name: 'Prod', environment: 'production', provider: 'edge' });
    const art = await artifacts.publish({ projectId: 'p1', version: '1.0.0', kind: 'bundle', content: '{}' });
    const dep = await deployments.deploy({ projectId: 'p1', targetId: 't1', artifactId: art.id, principal: sys });
    const health = await deployments.checkHealthAsync(dep.id);
    assert.equal(providerHealthChecked, true);
    assert.equal(health.message, 'live-ok');
    await deployments.rollback({ deploymentId: dep.id, principal: sys });
    await assert.rejects(
      () => deployments.rollback({ deploymentId: dep.id, principal: sys }),
      (err: unknown) => err instanceof OperationalError && err.code === 'DEPLOYMENT_ALREADY_ROLLED_BACK',
    );

    // BuildEngine forwards principal
    const pm = new ProjectManager({ storage: new InMemoryStorageAdapter(), authorization: auth });
    const p = await pm.create({ id: 'p_build', name: 'Build', initialFiles: { 'a.ts': '1' } }, { principal: sys });
    const build = new BuildEngine(new ArtifactRegistry(new InMemoryStorageAdapter()));
    await assert.rejects(() => build.buildProject(pm, p.id), AuthorizationError);
    assert.equal((await build.buildProject(pm, p.id, { principal: sys })).ok, true);

    // EnvironmentManager & InMemoryMemoryStore bounds
    const envs = new EnvironmentManager();
    envs.define('p1', 'development', { OK: 'yes' });
    assert.equal(envs.validate('p1', 'development', ['toString']).valid, false);
    const mem = new InMemoryMemoryStore({ maxEntries: 2 });
    await mem.set('session', 'a', 1);
    await mem.set('session', 'b', 2);
    await mem.set('session', 'c', 3);
    assert.equal(await mem.get('session', 'a'), undefined);

    // WorkflowEngine scoped/concurrent idempotency, mismatched resume, and event source
    const events = new EventBus();
    const sources: Array<string | undefined> = [];
    events.on('workflow:*', (env) => {
      sources.push(env.source);
    });
    const wf = new WorkflowEngine({ events });
    let execCount = 0;
    const defA = {
      id: 'wf-a',
      name: 'A',
      steps: [
        {
          kind: 'task' as const,
          id: 's1',
          name: 'S1',
          run: async () => {
            execCount += 1;
            await new Promise((r) => setTimeout(r, 20));
          },
        },
      ],
    };
    const defB = { id: 'wf-b', name: 'B', steps: [] };
    const [r1, r2] = await Promise.all([
      wf.run(defA, {}, { idempotencyKey: 'same-key' }),
      wf.run(defA, {}, { idempotencyKey: 'same-key' }),
    ]);
    assert.equal(execCount, 1);
    assert.equal(r1.deduplicatedByIdempotencyKey !== r2.deduplicatedByIdempotencyKey, true);
    const rB = await wf.run(defB, {}, { idempotencyKey: 'same-key' });
    assert.equal(rB.workflowId, 'wf-b');
    assert.equal(rB.deduplicatedByIdempotencyKey, false);
    await assert.rejects(
      () => wf.resume(defB, r1.runId),
      (err: unknown) => err instanceof OperationalError && err.code === 'WORKFLOW_CHECKPOINT_MISMATCH',
    );
    assert.ok(sources.length >= 2 && sources.every((s) => s === '@valdevra/workflows'));

    // PluginHost update requires installed & uninstall rejects when depended upon
    const plugins = new PluginHost({ authorization: auth });
    const basePlugin = { id: 'base', name: 'Base', version: '1.0.0', permissions: [], execute: () => 1 };
    const childPlugin = {
      id: 'child',
      name: 'Child',
      version: '1.0.0',
      dependencies: ['base'],
      permissions: [],
      execute: () => 2,
    };
    assert.throws(() => plugins.update('p1', basePlugin, sys), OperationalError);
    plugins.register(basePlugin);
    plugins.register(childPlugin);
    await plugins.install('p1', 'base', sys);
    await plugins.install('p1', 'child', sys);
    await assert.rejects(
      () => plugins.uninstall('p1', 'base', sys),
      (err: unknown) => err instanceof DependencyError && err.code === 'PLUGIN_IN_USE',
    );

    // Frameworks: escaping, package manager suppression, throwing readFile, peer SDK check
    const hostileName = 'demo</main>"{}; console.log(1);//';
    const expectedEntryByAdapter: ReadonlyArray<[string, Readonly<Record<string, string>>]> = [
      ['src/main.tsx', new ReactViteAdapter().getStarterFiles(hostileName)],
      ['app/page.tsx', new NextJsAdapter().getStarterFiles(hostileName)],
      ['src/server.ts', new NodeJsAdapter().getStarterFiles(hostileName)],
    ];
    for (const [entryPath, files] of expectedEntryByAdapter) {
      const source = files[entryPath];
      assert.ok(typeof source === 'string' && source.includes(JSON.stringify(hostileName)));
      assert.ok(!source.includes(hostileName));
    }
    const pmReg = createDefaultPackageManagerRegistry();
    assert.deepEqual(
      pmReg.detectAll(['package.json', 'pnpm-lock.yaml']).map((m) => m.adapter.id),
      ['pnpm'],
    );
    assert.deepEqual(
      pmReg.detectAll(['pyproject.toml', 'poetry.lock']).map((m) => m.adapter.id),
      ['poetry'],
    );

    const fwReg = new FrameworkRegistry();
    fwReg.register(new ReactViteAdapter());
    const detector = new TechnologyDetector({
      languages: createDefaultLanguageRegistry(),
      frameworks: fwReg,
      packageManagers: pmReg,
    });
    const profile = await detector.detect({
      files: ['package.json', 'src/App.tsx', 'Cargo.toml'],
      readFile: (filePath) => {
        if (filePath === 'Cargo.toml') throw new Error('unreadable');
        if (filePath === 'package.json') {
          return JSON.stringify({ dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' } });
        }
        return undefined;
      },
    });
    assert.ok(profile.frameworks.some((f) => f.id === 'react-vite'));
    assert.ok(profile.warnings.length > 0);

    const compat = inspectPackageCompatibility(
      { name: 'ext', version: '1.0.0', type: 'module', peerDependencies: { '@valdevra/core': '^1.0.0' } },
      { requireSdkCompatiblePeer: true, sdkVersion: '0.5.0' },
    );
    assert.ok(compat.issues.some((i) => i.code === 'SDK_PEER_MISMATCH'));

    // ToolBroker fails closed when approve throws
    const tools = new ToolBroker(auth);
    tools.registerTool({
      name: 'gated',
      description: 'Gated',
      requiresApproval: true,
      execute: () => 'should-not-run',
    });
    await assert.rejects(
      () =>
        tools.invoke({
          toolName: 'gated',
          projectId: 'p1',
          principal: sys,
          args: {},
          approve: () => {
            throw new Error('approver crashed');
          },
        }),
      AuthorizationError,
    );
    assert.equal(tools.getHistory('p1')[0]?.errorCode, 'TOOL_APPROVAL_ERROR');

    // StudioWorkspace.createProject rolls back on failure; dispose completes all steps
    const ws = createStudioWorkspace({ name: 'ws-regress', logLevel: 'error' });
    await ws.start();
    const viewer: SecurityPrincipal = {
      id: 'v_create',
      kind: 'user',
      roles: [],
      explicitPermissions: ['project:create', 'project:read'],
    };
    await assert.rejects(
      () =>
        ws.createProject({
          id: 'prj_orphan',
          name: 'Orphan',
          blueprintId: 'api-service',
          principal: viewer,
        }),
      AuthorizationError,
    );
    assert.equal(ws.projects.get('prj_orphan'), undefined);

    ws.executionProviders.register({
      id: 'bad-dispose',
      displayName: 'Bad Dispose Provider',
      locality: 'remote',
      capabilities: {
        commands: false,
        longRunningProcesses: false,
        filesystemAccess: false,
        networkAccess: false,
        streamingLogs: false,
        cancellation: false,
        osIsolation: false,
        supportedLanguages: ['python'],
      },
      discover: async () => ({ available: false, locality: 'remote', detectedRuntimes: {} }),
      healthCheck: async () => ({ healthy: false }),
      executeCommand: async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0 }),
      dispose: () => {
        throw new Error('provider dispose boom');
      },
    });
    await assert.rejects(() => ws.dispose(), /provider dispose boom/);
    assert.equal(ws.studio.state, 'disposed');
    assert.equal(ws.database.isConnected(), false);
  });
});
