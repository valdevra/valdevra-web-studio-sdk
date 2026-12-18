import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AuthorizationError,
  ValdevraFrameworkUnavailableError,
  createStudioWorkspace,
  detectBrowserCapabilities,
  type RuntimeProcessHealth,
  type RuntimeProcessRecord,
  type StudioWorkspace,
} from '@valdevra/valdevra-web-studio-sdk';
import type { SecurityPrincipal } from '@valdevra/security';

interface LastDeploymentRef {
  readonly ws: StudioWorkspace;
  readonly deploymentId: string;
  readonly environment: 'preview' | 'production';
}

export function ExecutionWorkflowView() {
  const browserCaps = useMemo(() => detectBrowserCapabilities(), []);
  const [actorRole, setActorRole] = useState<'developer' | 'admin'>('developer');
  const [targetEnv, setTargetEnv] = useState<'preview' | 'production'>('production');
  const [deployOutput, setDeployOutput] = useState<{
    readonly ok: boolean;
    readonly text: string;
  } | null>(null);
  const [canRollback, setCanRollback] = useState(false);
  const activeDeployRef = useRef<LastDeploymentRef | null>(null);

  const [valdevraMsg, setValdevraMsg] = useState<string>(
    'Click "Probe Valdevra.js Adapter" to verify the blocked external-source error contract.',
  );

  const [workflowPrompt, setWorkflowPrompt] = useState('Generate release summary for billing portal');
  const [requireApproval, setRequireApproval] = useState(true);
  const [approveTool, setApproveTool] = useState(true);
  const [workflowResult, setWorkflowResult] = useState<string | null>(null);
  const [sandboxRunsCount, setSandboxRunsCount] = useState(0);

  const runtimeWsRef = useRef<StudioWorkspace | null>(null);
  const [runtimeProcess, setRuntimeProcess] = useState<RuntimeProcessRecord | null>(null);
  const [runtimeHealth, setRuntimeHealth] = useState<RuntimeProcessHealth | null>(null);
  const [runtimeLogCount, setRuntimeLogCount] = useState(0);

  const getRuntimeWorkspace = (): StudioWorkspace => {
    if (!runtimeWsRef.current) {
      const ws = createStudioWorkspace({ name: 'runtime-panel', logLevel: 'warn' });
      ws.runtime.registerProvider({
        id: 'workbench-loopback-provider',
        supportedTargets: ['node'],
        startProcess: ({ port, log }) => {
          log(`Bound dev-server handler on loopback port ${port ?? 4173}.`);
          return {
            url: `http://127.0.0.1:${port ?? 4173}`,
            checkHealth: () => ({ healthy: true, detail: 'Loopback dev-server handle responding.' }),
            stop: () => {
              log('Closed loopback dev-server handle.');
            },
          };
        },
      });
      runtimeWsRef.current = ws;
    }
    return runtimeWsRef.current;
  };

  useEffect(() => {
    return () => {
      if (activeDeployRef.current) {
        void activeDeployRef.current.ws.dispose();
        activeDeployRef.current = null;
      }
      if (runtimeWsRef.current) {
        void runtimeWsRef.current.dispose();
        runtimeWsRef.current = null;
      }
    };
  }, []);

  const handleStartRuntimeProcess = async () => {
    const ws = getRuntimeWorkspace();
    const record = await ws.runtime.startProcess({
      id: 'dev-server',
      projectId: 'prj_workbench',
      name: 'Dev Server',
      target: 'node',
      command: 'dev',
      port: 4173,
      principal: ws.systemPrincipal,
    });
    setRuntimeProcess(record);
    setRuntimeHealth(null);
    setRuntimeLogCount(ws.runtime.getProcessLogs(record.id).length);
  };

  const handleCheckRuntimeHealth = async () => {
    if (!runtimeWsRef.current || !runtimeProcess) return;
    const health = await runtimeWsRef.current.runtime.checkProcessHealth(runtimeProcess.id);
    setRuntimeHealth(health);
    setRuntimeLogCount(runtimeWsRef.current.runtime.getProcessLogs(runtimeProcess.id).length);
  };

  const handleStopRuntimeProcess = async () => {
    if (!runtimeWsRef.current || !runtimeProcess) return;
    const stopped = await runtimeWsRef.current.runtime.stopProcess(
      runtimeProcess.id,
      runtimeWsRef.current.systemPrincipal,
    );
    setRuntimeProcess(stopped);
    setRuntimeHealth(null);
    setRuntimeLogCount(runtimeWsRef.current.runtime.getProcessLogs(stopped.id).length);
  };

  const handleRunBuildDeploy = async () => {
    if (activeDeployRef.current) {
      await activeDeployRef.current.ws.dispose();
      activeDeployRef.current = null;
      setCanRollback(false);
    }

    const ws = createStudioWorkspace({ name: 'exec-workbench', logLevel: 'warn' });
    await ws.start();
    try {
      const { project } = await ws.createProject({
        name: 'Release Target App',
        blueprintId: 'api-service',
      });
      const build = await ws.build.buildProject(ws.projects, project.id);
      ws.deployments.registerTarget({
        id: 'tgt_preview',
        name: 'Preview Edge',
        environment: 'preview',
        provider: 'edge-preview',
      });
      ws.deployments.registerTarget({
        id: 'tgt_prod',
        name: 'Production Cloud',
        environment: 'production',
        provider: 'managed-cloud',
      });

      const actor: SecurityPrincipal = {
        id: `usr_${actorRole}`,
        kind: 'user',
        roles: [actorRole],
      };

      const deployment = await ws.deployments.deploy({
        projectId: project.id,
        targetId: targetEnv === 'production' ? 'tgt_prod' : 'tgt_preview',
        artifactId: build.artifact!.id,
        principal: actor,
      });
      const health = await ws.deployments.checkHealthAsync(deployment.id);

      activeDeployRef.current = {
        ws,
        deploymentId: deployment.id,
        environment: targetEnv,
      };
      setCanRollback(true);
      setDeployOutput({
        ok: true,
        text: `Deployed ${deployment.environment} (${deployment.checksum}) by ${deployment.deployedBy}. Health: ${health.message}`,
      });
    } catch (err) {
      await ws.dispose();
      if (err instanceof AuthorizationError) {
        setDeployOutput({ ok: false, text: `RBAC Gate Blocked: ${err.message}` });
      } else {
        setDeployOutput({ ok: false, text: err instanceof Error ? err.message : String(err) });
      }
    }
  };

  const handleRollbackDeployment = async () => {
    const active = activeDeployRef.current;
    if (!active) return;

    const actor: SecurityPrincipal = {
      id: `usr_${actorRole}`,
      kind: 'user',
      roles: [actorRole],
    };

    try {
      const rolledBack = await active.ws.deployments.rollback({
        deploymentId: active.deploymentId,
        principal: actor,
        reason: 'Operator rollback triggered in workbench',
      });
      const health = await active.ws.deployments.checkHealthAsync(rolledBack.id);
      setCanRollback(false);
      await active.ws.dispose();
      activeDeployRef.current = null;
      setDeployOutput({
        ok: true,
        text: `Status: ${rolledBack.status} (${rolledBack.id}) by ${rolledBack.rolledBackBy}. Health: ${health.message}`,
      });
    } catch (err) {
      if (err instanceof AuthorizationError) {
        setDeployOutput({ ok: false, text: `Rollback RBAC Gate Blocked: ${err.message}` });
      } else {
        setDeployOutput({ ok: false, text: err instanceof Error ? err.message : String(err) });
      }
    }
  };

  const handleProbeValdevra = async () => {
    const ws = createStudioWorkspace();
    try {
      const adapter = ws.frameworks.require('valdevra-js');
      adapter.planBuild('demo-app');
    } catch (err) {
      if (err instanceof ValdevraFrameworkUnavailableError) {
        setValdevraMsg(`${err.code}: ${err.message}`);
      } else {
        setValdevraMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      await ws.dispose().catch(() => undefined);
    }
  };

  const handleRunWorkflow = async () => {
    const ws = createStudioWorkspace({ useDatabaseCheckpoints: true });
    try {
      await ws.start();
    ws.tools.registerTool({
      name: 'release-notes',
      description: 'Formats release notes',
      requiresApproval: requireApproval,
      execute: (args: { prompt: string }) => `approved-artifact:${args.prompt}`,
    });

    const agent: SecurityPrincipal = { id: 'agent_release', kind: 'agent', roles: ['agent'] };
    const result = await ws.workflows.run(
      {
        id: 'wf-ai-release',
        name: 'AI Release Check',
        steps: [
          {
            kind: 'task',
            id: 'ai-stream',
            name: 'AI Stream Completion',
            run: async ({ state }) => {
              let fullText = '';
              let chunkCount = 0;
              let totalTokens = 0;
              for await (const chunk of ws.ai.get().streamComplete({
                messages: [{ role: 'user', content: workflowPrompt }],
              })) {
                if (chunk.delta) {
                  fullText += chunk.delta;
                  chunkCount += 1;
                }
                if (chunk.done && chunk.usage) {
                  totalTokens = chunk.usage.totalTokens;
                }
              }
              state['aiText'] = fullText;
              state['chunkCount'] = chunkCount;
              state['totalTokens'] = totalTokens;
            },
          },
          {
            kind: 'parallel',
            id: 'checks',
            name: 'Parallel Verification',
            branches: [
              {
                kind: 'task',
                id: 'sandbox-check',
                name: 'Sandbox Boundary',
                run: async ({ state }) => {
                  const sb = await ws.sandbox.run(
                    {
                      projectId: 'p1',
                      timeoutMs: 1000,
                      maxOutputBytes: 4096,
                      allowedPermissions: ['file:read'],
                      allowNetwork: false,
                    },
                    agent,
                    () => 'sandbox-ok',
                  );
                  state['sandbox'] = sb.ok;
                },
              },
              {
                kind: 'task',
                id: 'tool-exec',
                name: 'Tool Broker Call',
                run: async ({ state }) => {
                  state['toolResult'] = await ws.tools.invoke({
                    toolName: 'release-notes',
                    projectId: 'p1',
                    principal: agent,
                    args: { prompt: workflowPrompt },
                    approve: () => approveTool,
                  });
                },
              },
            ],
          },
        ],
      },
      {} as Record<string, unknown>,
    );

    const checkpoints = await ws.database.find({
      collection: '__valdevra_workflow_checkpoints',
      where: { runId: result.runId },
    });
    const storedCp = await ws.workflows.getCheckpointStore().load(result.runId);
    const trackedRuns = ws.workflows.listRuns().length;
    const toolHistoryCount = ws.tools.getHistory().length;
    setSandboxRunsCount((prev) => prev + ws.sandbox.getHistory().length);
    setWorkflowResult(
      `Status: ${result.status.toUpperCase()} (${result.durationMs}ms) · Runs tracked: ${trackedRuns} · DB Checkpoints: ${checkpoints.length} (${storedCp?.completedStepIds.length ?? 0} steps saved) · Tool calls logged: ${toolHistoryCount} · Streamed ${String(result.state['chunkCount'] ?? 0)} chunks (${String(result.state['totalTokens'] ?? 0)} tokens) · AI: ${String(result.state['aiText'] ?? 'none')}`,
    );
    } catch (err) {
      setWorkflowResult(`Workflow error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      await ws.dispose().catch(() => undefined);
    }
  };

  return (
    <div className="space-y-8">
      <h1 className="sr-only">Execution, AI &amp; Workflows</h1>
      {/* Browser Capability & Execution Locality Strip */}
      <section
        aria-labelledby="browser-caps-heading"
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 id="browser-caps-heading" className="text-base font-semibold text-slate-900">
              Browser Capability &amp; Execution Locality
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Live probe via <code className="font-mono">detectBrowserCapabilities()</code>. The SDK runs strictly in the browser; native compilers, package installs, and OS-isolated containers connect via <code className="font-mono">ExternalExecutionProvider</code>.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-600 whitespace-nowrap">
            Host: {browserCaps.isBrowser ? 'browser' : 'non-browser'}
          </span>
        </div>

        <dl
          data-testid="browser-capabilities-strip"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs tabular-nums"
        >
          {(
            [
              ['Web Worker', browserCaps.webWorker],
              ['Fetch API', browserCaps.fetch],
              ['Crypto Subtle', browserCaps.cryptoSubtle],
              ['ReadableStream', browserCaps.readableStream],
              ['LocalStorage', browserCaps.localStorage],
            ] as const
          ).map(([label, supported]) => (
            <div
              key={label}
              className="px-3 py-2.5 rounded-md bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
            >
              <dt className="text-slate-600 truncate">{label}</dt>
              <dd className={`font-mono font-medium shrink-0 ${supported ? 'text-emerald-700' : 'text-amber-700'}`}>
                {supported ? 'Available' : 'Absent'}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Build & Production Deployment RBAC Gate */}
      <section aria-labelledby="deploy-heading" className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div>
          <h2 id="deploy-heading" className="text-lg font-semibold text-slate-900">
            Build, Artifact Checksum, Deployment Gate &amp; Rollback (<span className="font-mono">@valdevra/execution</span>)
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Verify that <code className="font-mono">developer</code> can deploy preview targets while <code className="font-mono">production</code> deploys and rollbacks require <code className="font-mono">admin</code> (<code className="font-mono">deployment:deploy</code>).
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="deploy-actor" className="block text-xs font-medium text-slate-600 mb-1.5">
              Deploying Principal Role
            </label>
            <select
              id="deploy-actor"
              value={actorRole}
              onChange={(e) => setActorRole(e.target.value as 'developer' | 'admin')}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="developer">developer (lacks deployment:deploy)</option>
              <option value="admin">admin (holds deployment:deploy)</option>
            </select>
          </div>

          <div>
            <label htmlFor="deploy-target" className="block text-xs font-medium text-slate-600 mb-1.5">
              Target Environment
            </label>
            <select
              id="deploy-target"
              value={targetEnv}
              onChange={(e) => setTargetEnv(e.target.value as 'preview' | 'production')}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="preview">preview (requires deployment:preview)</option>
              <option value="production">production (requires deployment:deploy)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleRunBuildDeploy}
            className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap"
          >
            Run Build &amp; Attempt Deployment
          </button>

          {canRollback && (
            <button
              type="button"
              onClick={handleRollbackDeployment}
              data-testid="rollback-deploy-btn"
              className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Rollback Last Deployment
            </button>
          )}
        </div>

        {deployOutput && (
          <div
            data-testid="deploy-result-banner"
            className={`p-3.5 rounded-lg border text-xs font-mono break-words ${
              deployOutput.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {deployOutput.text}
          </div>
        )}
      </section>

      {/* Managed Runtime Process & Sandbox Isolation Contract */}
      <section aria-labelledby="runtime-heading" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h3 id="runtime-heading" className="text-base font-semibold text-slate-900">
              Managed Runtime Process (<span className="font-mono">RuntimeManager</span>)
            </h3>
            <p className="mt-1 text-xs text-slate-600">
              Start, probe, and stop a registered <code className="font-mono">dev-server</code> handle via <code className="font-mono">RuntimeProvider</code>. Raw shell and <code className="font-mono">eval</code> execution remain disabled.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleStartRuntimeProcess}
              disabled={runtimeProcess?.status === 'running'}
              className="px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              Start dev-server
            </button>
            <button
              type="button"
              onClick={handleCheckRuntimeHealth}
              disabled={!runtimeProcess}
              className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              Check Health
            </button>
            <button
              type="button"
              onClick={handleStopRuntimeProcess}
              disabled={runtimeProcess?.status !== 'running'}
              className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              Stop Process
            </button>
          </div>

          <div
            data-testid="runtime-process-banner"
            className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-800 break-words tabular-nums"
          >
            {runtimeProcess
              ? `Process: ${runtimeProcess.id} · Status: ${runtimeProcess.status.toUpperCase()}${runtimeProcess.url ? ` · ${runtimeProcess.url}` : ''} · Logs: ${runtimeLogCount}${runtimeHealth ? ` · Health: ${runtimeHealth.healthy ? 'HEALTHY' : 'UNHEALTHY'} (${runtimeHealth.detail ?? runtimeHealth.status})` : ''}`
              : 'Status: IDLE · No managed runtime process started yet.'}
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-3">
          <h3 className="text-base font-semibold text-slate-900">
            Sandbox Isolation Contract
          </h3>
          <dl className="divide-y divide-slate-100 text-xs tabular-nums">
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-slate-500">Isolation model</dt>
              <dd className="font-mono text-slate-900">in-process-capability-gate</dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-slate-500">Timeout &amp; cancellation</dt>
              <dd className="font-medium text-emerald-700">Enforced</dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-slate-500">Output byte ceiling</dt>
              <dd className="font-medium text-emerald-700">Enforced</dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-slate-500">OS / VM isolation</dt>
              <dd className="font-medium text-rose-700">False (driver required)</dd>
            </div>
            <div className="py-2 flex items-center justify-between gap-3">
              <dt className="text-slate-500">Session sandbox runs</dt>
              <dd className="font-mono text-slate-900" data-testid="sandbox-runs-count">{sandboxRunsCount}</dd>
            </div>
          </dl>
        </div>
      </section>

      {/* Workflow + AI + ToolBroker & Blocked Valdevra.js */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              AI Streaming Contracts, ToolBroker &amp; Database-Checkpointed Workflow
            </h3>
            <p className="mt-1 text-xs text-slate-600">
              Executes <code className="font-mono">ContractTestAiProvider.streamComplete()</code> and parallel <code className="font-mono">WorkflowEngine</code> steps persisted via <code className="font-mono">DatabaseCheckpointStore</code>.
            </p>
          </div>

          <div>
            <label htmlFor="workflow-prompt" className="block text-xs font-medium text-slate-600 mb-1.5">
              Workflow Prompt Payload
            </label>
            <input
              id="workflow-prompt"
              type="text"
              value={workflowPrompt}
              onChange={(e) => setWorkflowPrompt(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            />
          </div>

          <div className="flex flex-wrap gap-4 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={requireApproval}
                onChange={(e) => setRequireApproval(e.target.checked)}
              />
              Tool requires human approval
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={approveTool}
                onChange={(e) => setApproveTool(e.target.checked)}
              />
              Grant tool execution approval
            </label>
          </div>

          <button
            type="button"
            onClick={handleRunWorkflow}
            className="px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Execute Orchestrated Workflow
          </button>

          {workflowResult && (
            <div
              data-testid="workflow-result-banner"
              className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-800 break-words tabular-nums"
            >
              {workflowResult}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h3 className="text-base font-semibold text-slate-900">
            Framework Adapter &amp; Valdevra.js Policy
          </h3>
          <p className="text-xs text-slate-600 leading-relaxed">
            Ready adapters cover React + Vite, Next.js App Router, and Node.js ESM services. Because the Valdevra.js repository is absent from this workspace, <code className="font-mono">ValdevraFrameworkAdapter</code> fails explicitly with <code className="font-mono">ValdevraFrameworkUnavailableError</code>.
          </p>
          <button
            type="button"
            onClick={handleProbeValdevra}
            className="w-full px-4 py-2 text-sm font-medium bg-white border border-rose-300 text-rose-700 rounded-lg hover:bg-rose-50 transition-colors whitespace-nowrap"
          >
            Probe Valdevra.js Adapter
          </button>
          <div
            data-testid="valdevra-probe-banner"
            className="p-3 rounded-lg bg-rose-50/70 border border-rose-200 text-xs font-mono text-rose-900 break-words"
          >
            {valdevraMsg}
          </div>
        </div>
      </section>
    </div>
  );
}
