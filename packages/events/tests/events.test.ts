import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventBus, HookManager } from '../src/index.ts';
import { AuthorizationEngine, AuthorizationError } from '@valdevra/security';
import { createCancellationToken } from '@valdevra/utilities';

describe('@valdevra/events', () => {
  it('dispatches prioritized wildcard events and isolates listener errors', async () => {
    const bus = new EventBus();
    const order: string[] = [];

    bus.on('project:*', () => {
      order.push('wildcard-low');
    }, { priority: 1 });
    bus.on('project:created', () => {
      order.push('exact-high');
    }, { priority: 10 });
    bus.once('project:created', () => {
      order.push('once');
    }, { priority: 5 });
    bus.on('project:created', () => {
      throw new Error('listener boom');
    }, { priority: 2 });

    const first = await bus.emit('project:created', { id: 'p1' });
    assert.deepEqual(order, ['exact-high', 'once', 'wildcard-low']);
    assert.equal(first.deliveredCount, 3);
    assert.equal(first.failures.length, 1);

    await bus.emit('project:created', { id: 'p2' });
    assert.equal(bus.getHistory().length, 2);
  });

  it('enforces hook authorization and supports cancellation', async () => {
    const auth = new AuthorizationEngine();
    const hooks = new HookManager({ authorization: auth });
    const viewer = { id: 'u1', kind: 'user' as const, roles: ['viewer'] };
    const admin = { id: 'u2', kind: 'user' as const, roles: ['admin'] };

    hooks.register({
      point: 'project:deploy',
      category: 'plugin',
      requiredPermission: { scope: 'deployment', action: 'deploy' },
      handler: () => 'deployed',
    });

    await assert.rejects(
      () => hooks.execute('project:deploy', {}, { principal: viewer }),
      AuthorizationError,
    );

    const ok = await hooks.execute('project:deploy', {}, { principal: admin });
    assert.equal(ok.outcomes[0]?.ok, true);
    assert.equal(ok.outcomes[0]?.result, 'deployed');

    const token = createCancellationToken();
    token.cancel('user aborted');
    await assert.rejects(() => hooks.execute('project:deploy', {}, { principal: admin, token }));
  });
});
