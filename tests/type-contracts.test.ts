import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ConfigurationEngine,
  EventBus,
  ServiceRegistry,
  WorkflowEngine,
  createServiceToken,
  createStudioWorkspace,
  type ApiEndpointDefinition,
  type EventEnvelope,
  type Result,
} from '@valdevra/valdevra-web-studio-sdk';
import {
  AuthorizationEngine,
  createSystemPrincipal,
} from '@valdevra/valdevra-web-studio-sdk/security';
import { SessionManager } from '@valdevra/valdevra-web-studio-sdk/authentication';
import { ApiRouter } from '@valdevra/valdevra-web-studio-sdk/api';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
function assertType<T extends true>(): T {
  return true as T;
}

// Compile-time type contract checks verified by `tsc --noEmit`
interface SampleMetrics {
  readonly count: number;
  readonly active: boolean;
}
const MetricsToken = createServiceToken<SampleMetrics>('MetricsToken');
function _resolveMetrics(r: ServiceRegistry) {
  return r.resolve(MetricsToken);
}
type TokenResolved = ReturnType<typeof _resolveMetrics>;
assertType<Equal<TokenResolved, SampleMetrics>>();

type SampleConfig = {
  readonly port: number;
  readonly mode: 'dev' | 'prod';
};
function _readPort(cfg: ConfigurationEngine<SampleConfig>) {
  return cfg.get('port');
}
type PortType = ReturnType<typeof _readPort>;
assertType<Equal<PortType, number>>();

function _subscribeMetrics(
  bus: EventBus,
  fn: (ev: EventEnvelope<{ readonly count: number }>) => void,
) {
  return bus.on<{ readonly count: number }>('metrics:updated', fn);
}
type UnsubscribeFn = ReturnType<typeof _subscribeMetrics>;
assertType<Equal<UnsubscribeFn, () => void>>();

type FlowState = { readonly stepCount: number };
function _runFlow(engine: WorkflowEngine<FlowState>, state: FlowState) {
  return engine.run({ id: 't', name: 't', steps: [] }, state);
}
type FlowRunReturn = Awaited<ReturnType<typeof _runFlow>>;
assertType<Equal<FlowRunReturn['state'], FlowState>>();

test('type-contracts: strongly typed SDK generics and subpath exports behave accurately at runtime', async () => {
  const registry = new ServiceRegistry();
  registry.register(MetricsToken, () => ({ count: 42, active: true }), {
    lifetime: 'singleton',
  });
  const metrics = registry.resolve(MetricsToken);
  assert.equal(metrics.count, 42);

  const okResult: Result<number> = { ok: true, value: 42 };
  assert.equal(okResult.value, 42);

  const auth = new AuthorizationEngine();
  const sessions = new SessionManager();
  const router = new ApiRouter({ authorization: auth, sessions });
  const endpoint: ApiEndpointDefinition<{ readonly label: string }, { readonly echoed: string }> = {
    id: 'echo',
    method: 'POST',
    path: '/echo',
    requireAuth: true,
    validateBody: (raw) => {
      const obj = raw as { label?: unknown };
      return { label: String(obj.label ?? '') };
    },
    handler: (req) => ({ echoed: req.body.label }),
  };
  router.register(endpoint);

  const sys = createSystemPrincipal('type-test');
  const sess = sessions.createSession({
    id: sys.id,
    displayName: 'Type Check',
    kind: sys.kind,
    roles: sys.roles,
  });
  const res = await router.dispatch({
    method: 'POST',
    path: '/echo',
    headers: { authorization: `Bearer ${sess.token}` },
    body: { label: 'typed-ok' },
  });
  assert.equal(res.status, 200);

  const ws = createStudioWorkspace({ name: 'type-workspace' });
  await ws.start();
  assert.equal(ws.studio.state, 'running');
  await ws.dispose();
});
