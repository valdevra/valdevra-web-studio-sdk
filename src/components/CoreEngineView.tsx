import { useEffect, useRef, useState } from 'react';
import type { LifecycleState, LogRecord } from '@valdevra/types';
import {
  ServiceRegistry,
  StudioInstance,
  createServiceToken,
  createStudio,
} from '@valdevra/core';

const LOGGER_DEMO_TOKEN = createServiceToken<{ name: string }>('demo.service.config');
const ENGINE_DEMO_TOKEN = createServiceToken<{ configName: string; startedAt: string }>(
  'demo.service.runtime',
);

const LIFECYCLE_STEPS: readonly LifecycleState[] = [
  'created',
  'configured',
  'initializing',
  'initialized',
  'starting',
  'running',
  'stopping',
  'stopped',
  'disposed',
];

export function CoreEngineView() {
  const studioRef = useRef<StudioInstance | null>(null);
  if (!studioRef.current) {
    const instance = createStudio({ name: 'Workbench Studio', logLevel: 'trace' });
    instance.registry.register(LOGGER_DEMO_TOKEN, () => ({ name: 'Workbench Config Service' }));
    instance.registry.register(
      ENGINE_DEMO_TOKEN,
      (ctx) => ({
        configName: ctx.resolve(LOGGER_DEMO_TOKEN).name,
        startedAt: new Date().toISOString(),
      }),
      { dependencies: [LOGGER_DEMO_TOKEN] },
    );
    studioRef.current = instance;
  }

  const studio = studioRef.current;
  const [studioId, setStudioId] = useState<string>(studio.id);
  const [lifecycleState, setLifecycleState] = useState<LifecycleState>(studio.state);
  const [logs, setLogs] = useState<readonly LogRecord[]>(() => studio.logBuffer.getRecords());
  const [registrations, setRegistrations] = useState(() => studio.registry.listRegistrations());
  const [diOutput, setDiOutput] = useState<string>(
    'Click "Resolve Graph" or "Test Cycle Guard" to inspect live ServiceRegistry behavior.',
  );
  const [diStatus, setDiStatus] = useState<'neutral' | 'success' | 'error'>('neutral');
  const [studioNameInput, setStudioNameInput] = useState('Workbench Studio');
  const [secretLogInput, setSecretLogInput] = useState('sample-api-key-fixture');

  useEffect(() => {
    return () => {
      void studioRef.current?.dispose().catch(() => undefined);
    };
  }, []);

  const syncState = () => {
    const current = studioRef.current!;
    setStudioId(current.id);
    setLifecycleState(current.state);
    setLogs(current.logBuffer.getRecords());
    setRegistrations(current.registry.listRegistrations());
  };

  const handleCreateNewStudio = () => {
    const previous = studioRef.current;
    if (previous) {
      void previous.dispose().catch(() => undefined);
    }
    const cleanName = studioNameInput.trim() || 'Workbench Studio';
    const next = createStudio({ name: cleanName, logLevel: 'trace' });
    next.registry.register(LOGGER_DEMO_TOKEN, () => ({ name: `${cleanName} Config` }));
    next.registry.register(
      ENGINE_DEMO_TOKEN,
      (ctx) => ({
        configName: ctx.resolve(LOGGER_DEMO_TOKEN).name,
        startedAt: new Date().toISOString(),
      }),
      { dependencies: [LOGGER_DEMO_TOKEN] },
    );
    next.logger.info('Created isolated StudioInstance', { studioId: next.id, name: next.name });
    studioRef.current = next;
    setDiStatus('neutral');
    setDiOutput(`New isolated instance "${next.name}" (${next.id}) initialized.`);
    syncState();
  };

  const runAction = async (action: 'configure' | 'initialize' | 'start' | 'stop' | 'dispose') => {
    try {
      const current = studioRef.current!;
      if (action === 'configure') current.configure();
      if (action === 'initialize') await current.initialize();
      if (action === 'start') await current.start();
      if (action === 'stop') await current.stop();
      if (action === 'dispose') await current.dispose();
    } catch (err) {
      studioRef.current!.logger.error('Lifecycle transition rejected', err);
    } finally {
      syncState();
    }
  };

  const handleResolveDi = () => {
    try {
      const current = studioRef.current!;
      const order = current.registry.getStartupOrder();
      const resolved = current.resolve(ENGINE_DEMO_TOKEN);
      current.logger.info('Resolved dependency graph', { startupOrder: order });
      setDiStatus('success');
      setDiOutput(
        `Startup order: [${order.join(' -> ')}]. Resolved ${ENGINE_DEMO_TOKEN.id} with dependency "${resolved.configName}".`,
      );
    } catch (err) {
      setDiStatus('error');
      setDiOutput(err instanceof Error ? err.message : String(err));
    } finally {
      syncState();
    }
  };

  const handleTestCircularDependency = () => {
    const testRegistry = new ServiceRegistry();
    const tokenA = createServiceToken<string>('auth.service');
    const tokenB = createServiceToken<string>('session.service');
    testRegistry.register(tokenA, (ctx) => ctx.resolve(tokenB), { dependencies: [tokenB] });
    testRegistry.register(tokenB, (ctx) => ctx.resolve(tokenA), { dependencies: [tokenA] });

    try {
      testRegistry.validateGraph();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      studioRef.current!.logger.warn('Circular dependency guard triggered', { detail: msg });
      setDiStatus('error');
      setDiOutput(msg);
      syncState();
    }
  };

  const handleEmitRedactedLog = () => {
    studioRef.current!.logger.child('security-audit').info('API credential passed in metadata', {
      apiKey: secretLogInput,
      password: 'sample-password-fixture',
      actor: 'workbench-user',
    });
    syncState();
  };

  return (
    <div className="space-y-8">
      {/* Studio Instance & Lifecycle Controller */}
      <section aria-labelledby="lifecycle-heading" className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 id="lifecycle-heading" className="text-lg font-semibold text-slate-900">
              SDK Instance &amp; Lifecycle State Machine
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Drive a live <span className="font-mono text-slate-800">@valdevra/core</span> StudioInstance across its 10-state lifecycle FSM.
            </p>
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500">Current State</div>
            <div
              data-testid="studio-lifecycle-state"
              className="mt-0.5 text-base font-semibold font-mono text-sky-700"
            >
              {lifecycleState}
            </div>
          </div>
        </div>

        {/* Instance Creator */}
        <div className="flex flex-wrap items-end gap-3 pt-2 border-t border-slate-100">
          <div className="flex-1 min-w-[220px]">
            <label htmlFor="studio-name-input" className="block text-xs font-medium text-slate-600 mb-1.5">
              Instance Name
            </label>
            <input
              id="studio-name-input"
              type="text"
              value={studioNameInput}
              onChange={(e) => setStudioNameInput(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>
          <button
            type="button"
            onClick={handleCreateNewStudio}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            Reset / New Instance
          </button>
        </div>

        {/* State progression visualizer */}
        <div className="space-y-2">
          <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-2">
            {LIFECYCLE_STEPS.map((step) => {
              const active = lifecycleState === step;
              return (
                <div
                  key={step}
                  className={`px-2.5 py-2 rounded-md border text-center font-mono text-xs ${
                    active
                      ? 'bg-sky-600 border-sky-600 text-white font-semibold'
                      : 'bg-slate-50 border-slate-200 text-slate-600'
                  }`}
                >
                  {step}
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-500">
            Showing the 9 standard progression states; initialization or startup errors transition into the 10th <span className={`font-mono ${lifecycleState === 'failed' ? 'text-rose-700 font-semibold' : 'text-slate-700'}`}>failed</span> state.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => runAction('configure')}
            className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            Configure
          </button>
          <button
            type="button"
            onClick={() => runAction('initialize')}
            className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            Initialize
          </button>
          <button
            type="button"
            onClick={() => runAction('start')}
            className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
          >
            Start Studio
          </button>
          <button
            type="button"
            onClick={() => runAction('stop')}
            className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            Stop
          </button>
          <button
            type="button"
            onClick={() => runAction('dispose')}
            className="px-4 py-2 text-sm font-medium bg-white border border-rose-200 text-rose-700 rounded-lg hover:bg-rose-50 transition-colors whitespace-nowrap shrink-0"
          >
            Dispose
          </button>
          <span className="ml-auto text-xs font-mono text-slate-500 break-words">
            Instance ID: {studioId}
          </span>
        </div>
      </section>

      {/* Service Registry & Dependency Injection */}
      <section aria-labelledby="di-heading" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 id="di-heading" className="text-base font-semibold text-slate-900">
                Service Registry &amp; Dependency Injection
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Registered services in active container ({registrations.length} tokens)
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleResolveDi}
                className="px-3.5 py-2 text-xs font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
              >
                Resolve Graph
              </button>
              <button
                type="button"
                onClick={handleTestCircularDependency}
                className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                Test Cycle Guard
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Service Token</th>
                  <th className="py-2.5 px-4">Lifetime</th>
                  <th className="py-2.5 px-4">Dependencies</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {registrations.map((reg) => (
                  <tr key={reg.token.id}>
                    <td className="py-2.5 px-4 font-mono text-slate-900">{reg.token.id}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">{reg.lifetime}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600">
                      {reg.dependencies.length > 0
                        ? reg.dependencies.map((d) => d.id).join(', ')
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div
            data-testid="di-result-banner"
            className={`p-3.5 rounded-lg border text-xs font-mono break-words ${
              diStatus === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : diStatus === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            {diOutput}
          </div>
        </div>

        {/* Logger Redaction Tester */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Sensitive-Data Log Redaction
              </h3>
              <p className="text-xs text-slate-600 mt-1">
                Emit a structured log with sensitive fields (<code className="font-mono text-slate-800">apiKey</code>,{' '}
                <code className="font-mono text-slate-800">password</code>) to verify automatic masking before transport storage.
              </p>
            </div>
            <div>
              <label htmlFor="secret-log-input" className="block text-xs font-medium text-slate-600 mb-1.5">
                Simulated API Key Metadata
              </label>
              <input
                id="secret-log-input"
                type="text"
                value={secretLogInput}
                onChange={(e) => setSecretLogInput(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleEmitRedactedLog}
            className="w-full px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Emit Structured Log with Secret
          </button>
        </div>
      </section>

      {/* Structured Log Table */}
      <section aria-labelledby="logs-heading" className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h3 id="logs-heading" className="text-base font-semibold text-slate-900">
            MemoryLogTransport Buffer ({logs.length} records)
          </h3>
          <button
            type="button"
            onClick={() => {
              studioRef.current!.logBuffer.clear();
              syncState();
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            Clear Buffer
          </button>
        </div>

        {logs.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No log records in MemoryLogTransport. Trigger a lifecycle transition or emit a structured log above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-6">Timestamp</th>
                  <th className="py-2.5 px-4">Level</th>
                  <th className="py-2.5 px-4">Namespace</th>
                  <th className="py-2.5 px-4">Message</th>
                  <th className="py-2.5 px-6">Redacted Metadata</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-mono">
                {[...logs].reverse().map((rec, idx) => (
                  <tr key={`${rec.timestamp}-${idx}`} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-6 text-slate-500 tabular-nums whitespace-nowrap">
                      {rec.timestamp.slice(11, 23)}
                    </td>
                    <td
                      className={`py-2.5 px-4 uppercase font-semibold whitespace-nowrap ${
                        rec.level === 'error' || rec.level === 'fatal'
                          ? 'text-rose-700'
                          : rec.level === 'warn'
                            ? 'text-amber-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {rec.level}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                      {rec.namespace ?? 'root'}
                    </td>
                    <td className="py-2.5 px-4 font-sans text-sm text-slate-900">{rec.message}</td>
                    <td className="py-2.5 px-6 text-slate-600 max-w-md truncate">
                      {rec.metadata ? JSON.stringify(rec.metadata) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
