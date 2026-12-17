import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DependencyError,
  LifecycleError,
  LifecycleManager,
  MemoryLogTransport,
  ServiceRegistry,
  StructuredLogger,
  ValidationError,
  createServiceToken,
  createStudio,
  normalizeError,
} from '../src/index.ts';

test('errors: structured error serialization and normalization', () => {
  const valErr = new ValidationError('Invalid port', {
    code: 'INVALID_PORT',
    metadata: { field: 'port' },
  });
  const json = valErr.toJSON();
  assert.equal(json.code, 'INVALID_PORT');
  assert.equal(json.category, 'validation');
  assert.equal(json.retryable, false);

  const normalized = normalizeError(new Error('boom'), 'TEST_FAILURE');
  assert.equal(normalized.code, 'TEST_FAILURE');
  assert.equal(normalized.category, 'operational');
});

test('logging: filters levels, merges child context, and redacts secrets', () => {
  const transport = new MemoryLogTransport();
  const root = new StructuredLogger({
    level: 'info',
    namespace: 'sdk',
    transports: [transport],
  });

  root.debug('should be filtered');
  const child = root.child('auth', { projectId: 'proj_1' });
  child.info('token issued', { apiKey: 'sk-live-secret', nested: { password: 'pw' } });

  const records = transport.getRecords();
  assert.equal(records.length, 1);
  assert.equal(records[0]?.namespace, 'sdk:auth');
  assert.equal(records[0]?.metadata?.apiKey, '[REDACTED]');
  assert.deepEqual(records[0]?.metadata?.nested, { password: '[REDACTED]' });
});

test('lifecycle: enforces valid 10-state FSM and rejects invalid transitions', async () => {
  const states: string[] = [];
  const lm = new LifecycleManager({
    onTransition: (t) => states.push(`${t.from}->${t.to}`),
  });

  assert.equal(lm.state, 'created');
  lm.configure();
  await lm.initialize();
  await lm.start();
  assert.equal(lm.state, 'running');

  await assert.rejects(async () => {
    lm.configure();
  }, LifecycleError);

  await lm.stop();
  await lm.dispose();
  assert.equal(lm.state, 'disposed');
  assert.deepEqual(states, [
    'created->configured',
    'configured->initializing',
    'initializing->initialized',
    'initialized->starting',
    'starting->running',
    'running->stopping',
    'stopping->stopped',
    'stopped->disposed',
  ]);
});

test('di: resolves singletons, scopes, detects cycles, and disposes in reverse order', async () => {
  const registry = new ServiceRegistry();
  const disposed: string[] = [];

  const dbToken = createServiceToken<{ id: string }>('db');
  const repoToken = createServiceToken<{ dbId: string }>('repo');
  const reqToken = createServiceToken<{ reqNum: number }>('req');

  let reqCounter = 0;
  registry.register(dbToken, () => ({ id: 'db-1' }), {
    dispose: () => {
      disposed.push('db');
    },
  });
  registry.register(
    repoToken,
    (ctx) => ({ dbId: ctx.resolve(dbToken).id }),
    {
      dependencies: [dbToken],
      dispose: () => {
        disposed.push('repo');
      },
    },
  );
  registry.register(reqToken, () => ({ reqNum: ++reqCounter }), { lifetime: 'scoped' });

  assert.deepEqual(registry.getStartupOrder(), ['db', 'repo', 'req']);
  const repo = registry.resolve(repoToken);
  assert.equal(repo.dbId, 'db-1');

  assert.throws(() => registry.resolve(reqToken), DependencyError);
  const scopeA = registry.createScope();
  const scopeB = registry.createScope();
  assert.equal(scopeA.resolve(reqToken).reqNum, 1);
  assert.equal(scopeA.resolve(reqToken).reqNum, 1);
  assert.equal(scopeB.resolve(reqToken).reqNum, 2);

  await registry.disposeAll();
  assert.deepEqual(disposed, ['repo', 'db']);
});

test('di: detects circular dependencies with cycle path', () => {
  const registry = new ServiceRegistry();
  const a = createServiceToken<string>('svc.a');
  const b = createServiceToken<string>('svc.b');

  registry.register(a, (ctx) => ctx.resolve(b), { dependencies: [b] });
  registry.register(b, (ctx) => ctx.resolve(a), { dependencies: [a] });

  assert.throws(() => registry.validateGraph(), /svc\.a -> svc\.b -> svc\.a/);
  assert.throws(() => registry.resolve(a), /svc\.a -> svc\.b -> svc\.a/);
});

test('studio: isolates multiple studio instances cleanly', async () => {
  const studio1 = createStudio({ name: 'Alpha Studio' });
  const studio2 = createStudio({ name: 'Beta Studio' });

  assert.notEqual(studio1.id, studio2.id);
  await studio1.start();
  assert.equal(studio1.state, 'running');
  assert.equal(studio2.state, 'created');

  await studio1.dispose();
  assert.equal(studio1.state, 'disposed');
  assert.equal(studio2.state, 'created');
});
