import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafePath,
  chunk,
  compareSemVer,
  createCancellationToken,
  createDisposableGroup,
  createId,
  createRequestDeduplicator,
  createResourceRef,
  deepFreeze,
  deepMerge,
  detectBrowserCapabilities,
  FallbackWorkerTaskRunner,
  formatResourceRef,
  groupBy,
  isValidId,
  normalizePath,
  parseSemVer,
  partition,
  resolveSafeRelativePath,
  retryWithBackoff,
  runWithConcurrency,
  safeJsonStringify,
  satisfiesRange,
  uniqueBy,
  withTimeout,
} from '../src/index.ts';

test('identity: creates and validates prefixed IDs and resource refs', () => {
  const id = createId('proj');
  assert.equal(isValidId(id, 'proj'), true);
  assert.equal(isValidId(id, 'sdk'), false);
  assert.equal(isValidId('../bad', 'proj'), false);

  const ref = createResourceRef('project', id, { namespace: 'acme', version: '1.0.0' });
  assert.equal(formatResourceRef(ref), `project:acme/${id}@1.0.0`);
});

test('object: deepMerge merges nested objects and blocks prototype pollution', () => {
  const base = { server: { port: 3000, host: 'localhost' }, tags: ['a'] };
  const malicious = JSON.parse('{"__proto__":{"polluted":true},"server":{"port":4000}}') as Record<
    string,
    unknown
  >;

  const merged = deepMerge(base, malicious);
  assert.deepEqual(merged, { server: { port: 4000, host: 'localhost' }, tags: ['a'] });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);

  const frozen = deepFreeze({ nested: { flag: true } });
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(Object.isFrozen(frozen.nested), true);
});

test('path: blocks traversal, absolute paths, and null bytes', () => {
  assert.equal(normalizePath('src\\components/../index.ts'), 'src/index.ts');

  const safe = resolveSafeRelativePath('/workspaces/app-1', 'src/pages/home.ts');
  assert.equal(safe.ok, true);
  if (safe.ok) {
    assert.equal(safe.value, '/workspaces/app-1/src/pages/home.ts');
  }

  const traversal = resolveSafeRelativePath('/workspaces/app-1', '../../etc/passwd');
  assert.equal(traversal.ok, false);

  const abs = resolveSafeRelativePath('/workspaces/app-1', '/etc/passwd');
  assert.equal(abs.ok, false);

  assert.throws(() => assertSafePath('/workspaces/app-1', 'a\0b'));
});

test('version: parses, compares, and evaluates SemVer ranges', () => {
  const v1 = parseSemVer('1.2.3-alpha.1');
  const v2 = parseSemVer('1.2.3');
  assert.equal(v1.ok && v2.ok, true);
  if (v1.ok && v2.ok) {
    assert.equal(compareSemVer(v1.value, v2.value), -1);
  }

  assert.equal(satisfiesRange('1.4.2', '^1.2.0'), true);
  assert.equal(satisfiesRange('2.0.0', '^1.2.0'), false);
  assert.equal(satisfiesRange('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesRange('1.3.0', '~1.2.3'), false);
  assert.equal(satisfiesRange('1.5.0', '>=1.2.0 <2.0.0'), true);
});

test('serialization: redacts sensitive keys and handles circular references', () => {
  const obj: Record<string, unknown> = {
    name: 'demo',
    apiKey: 'secret-value-123',
    nested: { password: 'hidden' },
  };
  obj.self = obj;

  const result = safeJsonStringify(obj);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.value.includes('secret-value-123'), false);
    assert.equal(result.value.includes('hidden'), false);
    assert.equal(result.value.includes('[REDACTED]'), true);
    assert.equal(result.value.includes('[Circular]'), true);
  }
});

test('async: timeout, cancellation, retryWithBackoff, and bounded concurrency', async () => {
  await assert.rejects(
    withTimeout(new Promise((resolve) => setTimeout(resolve, 100)), 10, 'SlowOp'),
    /timed out/,
  );

  let attempts = 0;
  const recovered = await retryWithBackoff(
    async () => {
      attempts++;
      if (attempts < 3) throw new Error('transient');
      return 'ok';
    },
    { maxAttempts: 4, initialDelayMs: 5 },
  );
  assert.equal(recovered, 'ok');
  assert.equal(attempts, 3);

  const token = createCancellationToken();
  token.cancel('user aborted');
  assert.equal(token.isCancelled, true);
  assert.throws(() => token.throwIfCancelled(), /user aborted/);

  const doubled = await runWithConcurrency([1, 2, 3, 4], 2, async (n) => n * 2);
  assert.deepEqual(doubled, [2, 4, 6, 8]);
});

test('array: uniqueBy, groupBy (null-proto), chunk, and partition', () => {
  const unique = uniqueBy(
    [
      { id: 'a', v: 1 },
      { id: 'b', v: 2 },
      { id: 'a', v: 3 },
    ],
    (x) => x.id,
  );
  assert.deepEqual(unique, [
    { id: 'a', v: 1 },
    { id: 'b', v: 2 },
  ]);

  const grouped = groupBy(['py', 'ts', 'tsx'], (s) => (s.startsWith('t') ? 'ts-family' : 'other'));
  assert.equal(Object.getPrototypeOf(grouped), null);
  assert.deepEqual(grouped['ts-family'], ['ts', 'tsx']);

  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.throws(() => chunk([1], 0));

  const [evens, odds] = partition([1, 2, 3, 4], (n) => n % 2 === 0);
  assert.deepEqual(evens, [2, 4]);
  assert.deepEqual(odds, [1, 3]);
});

test('resource: createDisposableGroup disposes LIFO, aggregates errors, and is idempotent', async () => {
  const order: string[] = [];
  const group = createDisposableGroup('test');
  group.add(() => {
    order.push('first');
  });
  group.add({
    dispose: async () => {
      order.push('second');
      throw new Error('err-2');
    },
  });
  const removeThird = group.add(() => {
    order.push('removed');
  });
  removeThird();
  group.add(() => {
    order.push('fourth');
    throw new Error('err-4');
  });

  await assert.rejects(() => group.dispose(), AggregateError);
  assert.deepEqual(order, ['fourth', 'second', 'first']);
  assert.equal(group.isDisposed, true);
  await group.dispose();
  assert.deepEqual(order, ['fourth', 'second', 'first']);
});

test('async: createRequestDeduplicator coalesces concurrent in-flight calls and clears on settle', async () => {
  const dedup = createRequestDeduplicator<string>();
  let calls = 0;
  const factory = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return `resp-${calls}`;
  };

  const [a, b, c] = await Promise.all([
    dedup.run('k1', factory),
    dedup.run('k1', factory),
    dedup.run('k1', factory),
  ]);
  assert.equal(a, 'resp-1');
  assert.equal(b, 'resp-1');
  assert.equal(c, 'resp-1');
  assert.equal(calls, 1);
  assert.equal(dedup.size(), 0);

  const next = await dedup.run('k1', factory);
  assert.equal(next, 'resp-2');
});

test('browser: detects capabilities safely and runs FallbackWorkerTaskRunner asynchronously', async () => {
  const fakeScope = {
    window: {},
    document: {},
    fetch: () => undefined,
    AbortController: function AbortController() {},
    Worker: function Worker() {},
    crypto: { subtle: {} },
    get localStorage() {
      throw new Error('SecurityError');
    },
    ReadableStream: function ReadableStream() {},
    performance: { now: () => 0 },
  };
  const report = detectBrowserCapabilities(fakeScope);
  assert.equal(report.isBrowser, true);
  assert.equal(report.webWorker, true);
  assert.equal(report.localStorage, false);
  assert.equal(report.fileSystemAccess, false);

  const nodeReport = detectBrowserCapabilities();
  assert.equal(nodeReport.isBrowser, false);

  const runner = new FallbackWorkerTaskRunner();
  assert.equal(runner.isWorkerBacked, false);
  runner.register<{ n: number }, number>('double', ({ n }) => n * 2);
  const res = await runner.run<{ n: number }, number>({ type: 'double', payload: { n: 21 } });
  assert.equal(res.value, 42);
  assert.equal(res.executedIn, 'main-thread-fallback');
  runner.dispose();
  await assert.rejects(() => runner.run({ type: 'double', payload: { n: 1 } }));
});
