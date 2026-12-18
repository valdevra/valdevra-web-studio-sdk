import { useRef, useState } from 'react';
import type { ConfigEnvironment, ConfigSnapshot } from '@valdevra/types';
import {
  ConfigurationEngine,
  InMemorySecretProvider,
  createSecretRef,
  defineConfigSchema,
} from '@valdevra/configuration';

interface StudioWorkbenchConfig extends Record<string, unknown> {
  appName: string;
  port: number;
  strictIsolation: boolean;
  apiToken: unknown;
}

const WORKBENCH_CONFIG_SCHEMA = defineConfigSchema<StudioWorkbenchConfig>({
  schemaVersion: '1.0.0',
  defaults: {
    appName: 'Valdevra Web Studio Workspace',
    port: 3000,
    strictIsolation: true,
    apiToken: createSecretRef('VWS_API_KEY', 'memory'),
  },
  fields: {
    appName: { type: 'string', required: true, minLength: 3 },
    port: { type: 'number', required: true, min: 1024, max: 65535 },
    strictIsolation: { type: 'boolean', required: true },
    apiToken: { type: 'string', secret: true },
  },
});

const WORKBENCH_ENV_OVERRIDES = {
  preview: { port: 4173, strictIsolation: true },
  staging: { port: 8080, strictIsolation: true },
  production: { port: 8443, strictIsolation: true },
  testing: { port: 4100, strictIsolation: true },
} as const;

export function ConfigurationView() {
  const secretProviderRef = useRef<InMemorySecretProvider | null>(null);
  if (!secretProviderRef.current) {
    secretProviderRef.current = new InMemorySecretProvider({
      VWS_API_KEY: 'demo-fixture-secret-value',
    });
  }

  const engineRef = useRef<ConfigurationEngine<StudioWorkbenchConfig> | null>(null);
  if (!engineRef.current) {
    engineRef.current = new ConfigurationEngine({
      category: 'sdk',
      environment: 'development',
      schema: WORKBENCH_CONFIG_SCHEMA,
      environmentOverrides: WORKBENCH_ENV_OVERRIDES,
      secretProvider: secretProviderRef.current,
    });
  }

  const [environment, setEnvironment] = useState<ConfigEnvironment>('development');
  const [appName, setAppName] = useState(String(engineRef.current.get('appName')));
  const [portInput, setPortInput] = useState(String(engineRef.current.get('port')));
  const [strictIsolation, setStrictIsolation] = useState(
    Boolean(engineRef.current.get('strictIsolation')),
  );
  const [snapshot, setSnapshot] = useState<ConfigSnapshot<StudioWorkbenchConfig>>(() =>
    engineRef.current!.getSnapshot(),
  );
  const [safeJson, setSafeJson] = useState(() => engineRef.current!.serializeSafe());
  const [validationError, setValidationError] = useState<string | null>(null);
  const [resolvedSecretView, setResolvedSecretView] = useState<string | null>(null);

  const handleEnvironmentSwitch = (nextEnv: ConfigEnvironment) => {
    try {
      const nextEngine = new ConfigurationEngine({
        category: 'sdk',
        environment: nextEnv,
        schema: WORKBENCH_CONFIG_SCHEMA,
        initialValues: { appName },
        environmentOverrides: WORKBENCH_ENV_OVERRIDES,
        secretProvider: secretProviderRef.current!,
      });
      engineRef.current = nextEngine;
      setEnvironment(nextEnv);
      setPortInput(String(nextEngine.get('port')));
      setStrictIsolation(Boolean(nextEngine.get('strictIsolation')));
      setSnapshot(nextEngine.getSnapshot());
      setSafeJson(nextEngine.serializeSafe());
      setValidationError(null);
      setResolvedSecretView(null);
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplyUpdate = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    const parsedPort = Number(portInput);
    try {
      const next = engineRef.current!.update({
        appName,
        port: Number.isNaN(parsedPort) ? (-1 as unknown as number) : parsedPort,
        strictIsolation,
      });
      setSnapshot(next);
      setSafeJson(engineRef.current!.serializeSafe());
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleResolveSecrets = async () => {
    const resolved = await engineRef.current!.resolveSecrets();
    setResolvedSecretView(JSON.stringify(resolved, null, 2));
  };

  return (
    <div className="space-y-8">
      <section aria-labelledby="config-heading" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <form
          onSubmit={handleApplyUpdate}
          className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-5"
        >
          <div>
            <h1 id="config-heading" className="text-lg font-semibold text-slate-900">
              Schema-Validated Configuration Engine
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              Updates produce deep-frozen <span className="font-mono text-slate-800">ConfigSnapshot</span> revisions (scope: <span className="font-mono text-slate-800">sdk</span>) across all 5 <span className="font-mono text-slate-800">ConfigEnvironment</span> overlays and reject out-of-range inputs (port must be 1024–65535).
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="cfg-env" className="block text-xs font-medium text-slate-600 mb-1.5">
                Environment Overlay
              </label>
              <select
                id="cfg-env"
                value={environment}
                onChange={(e) => handleEnvironmentSwitch(e.target.value as ConfigEnvironment)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                <option value="development">development (port 3000)</option>
                <option value="testing">testing (port 4100)</option>
                <option value="preview">preview (port 4173)</option>
                <option value="staging">staging (port 8080)</option>
                <option value="production">production (port 8443)</option>
              </select>
            </div>

            <div>
              <label htmlFor="cfg-port" className="block text-xs font-medium text-slate-600 mb-1.5">
                Port (1024 – 65535)
              </label>
              <input
                id="cfg-port"
                type="number"
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          </div>

          <div>
            <label htmlFor="cfg-name" className="block text-xs font-medium text-slate-600 mb-1.5">
              Application Name (min 3 chars)
            </label>
            <input
              id="cfg-name"
              type="text"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="flex items-center gap-2.5">
            <input
              id="cfg-isolation"
              type="checkbox"
              checked={strictIsolation}
              onChange={(e) => setStrictIsolation(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
            />
            <label htmlFor="cfg-isolation" className="text-sm text-slate-700">
              Enforce strict project boundary isolation
            </label>
          </div>

          {validationError && (
            <div
              role="alert"
              data-testid="config-validation-error"
              className="p-3.5 rounded-lg border border-rose-200 bg-rose-50 text-xs font-mono text-rose-800 break-words"
            >
              {validationError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
            >
              Validate &amp; Apply Update
            </button>
            <button
              type="button"
              onClick={handleResolveSecrets}
              className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              Resolve SecretProvider
            </button>
          </div>
        </form>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="text-base font-semibold text-slate-900">
                Immutable Snapshot Output (<span className="font-mono">serializeSafe()</span>)
              </h2>
              <span
                data-testid="snapshot-revision"
                className="text-xs font-mono tabular-nums text-slate-500"
              >
                Revision #{snapshot.revision} · Frozen: {String(Object.isFrozen(snapshot.data))}
              </span>
            </div>
            <pre
              data-testid="safe-config-json"
              className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed"
            >
              {safeJson}
            </pre>
          </div>

          {resolvedSecretView && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-amber-700">
                Explicitly Resolved Secrets (Authorized Runtime Context Only)
              </div>
              <pre className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-950 text-xs font-mono overflow-x-auto">
                {resolvedSecretView}
              </pre>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
