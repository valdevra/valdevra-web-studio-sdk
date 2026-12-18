import { useState } from 'react';
import {
  BookOpen,
  Bot,
  Boxes,
  Cpu,
  Play,
  Rocket,
  Settings2,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import {
  AUTONOMOUS_GENERATOR_STAGES,
  AuthorizationError,
  VWS_IDENTITY,
  ValdevraFrameworkUnavailableError,
  createStudioWorkspace,
} from '@valdevra/valdevra-web-studio-sdk';
import { OverviewView } from './components/OverviewView';
import { CoreEngineView } from './components/CoreEngineView';
import { SecurityProjectsView } from './components/SecurityProjectsView';
import { ExecutionWorkflowView } from './components/ExecutionWorkflowView';
import { AgentsGeneratorView } from './components/AgentsGeneratorView';
import { ConfigurationView } from './components/ConfigurationView';
import { UtilitiesView } from './components/UtilitiesView';
import { DocsView } from './components/DocsView';

type NavTabId =
  | 'overview'
  | 'core'
  | 'projects'
  | 'execution'
  | 'agents'
  | 'configuration'
  | 'utilities'
  | 'docs';

interface NavItem {
  readonly id: NavTabId;
  readonly label: string;
  readonly breadcrumb: string;
  readonly icon: typeof Boxes;
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: 'overview', label: 'Overview & DAG', breadcrumb: 'Overview & 16-Package DAG', icon: Boxes },
  { id: 'core', label: 'Core Engine & DI', breadcrumb: 'Core Engine & DI', icon: Cpu },
  { id: 'projects', label: 'Security & Projects', breadcrumb: 'Security, Blueprints & Projects', icon: ShieldCheck },
  { id: 'execution', label: 'Execution, AI & Flows', breadcrumb: 'Execution, AI & Workflows', icon: Rocket },
  { id: 'agents', label: 'Agents & Generator', breadcrumb: 'Agents & Autonomous Generator', icon: Bot },
  { id: 'configuration', label: 'Configuration', breadcrumb: 'Configuration Engine', icon: Settings2 },
  { id: 'utilities', label: 'Types & Utilities', breadcrumb: 'Types & Utilities', icon: Wrench },
  { id: 'docs', label: VWS_IDENTITY.documentationName, breadcrumb: `${VWS_IDENTITY.documentationName} & ADRs`, icon: BookOpen },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTabId>('overview');
  const [smokeResult, setSmokeResult] = useState<{
    readonly ok: boolean;
    readonly summary: string;
  } | null>(null);
  const [runningSmoke, setRunningSmoke] = useState(false);

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0]!;

  const handleSelectTab = (tab: NavTabId) => {
    setActiveTab(tab);
    window.scrollTo({ top: 0, behavior: 'instant' });
  };

  const handleRunFullSdkCheck = async () => {
    setRunningSmoke(true);
    const ws = createStudioWorkspace({ name: 'VWS Browser E2E Check', logLevel: 'info' });
    try {
      await ws.start();

      const { project } = await ws.createProject({
        name: 'Browser Smoke App',
        blueprintId: 'saas-dashboard',
      });

      const techProfile = await ws.technology.detect({
        files: ['package.json', 'src/App.tsx', 'src/health.ts'],
        packageJson: { dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' } },
      });

      const build = await ws.build.buildProject(ws.projects, project.id);
      ws.deployments.registerTarget({
        id: 'prod',
        name: 'Production',
        environment: 'production',
        provider: 'edge',
      });

      let prodGateBlockedDev = false;
      try {
        await ws.deployments.deploy({
          projectId: project.id,
          targetId: 'prod',
          artifactId: build.artifact!.id,
          principal: { id: 'dev_smoke', kind: 'user', roles: ['developer'] },
        });
      } catch (err) {
        prodGateBlockedDev = err instanceof AuthorizationError;
      }

      const session = ws.sessions.createSession({
        id: ws.systemPrincipal.id,
        displayName: 'Workspace System',
        kind: ws.systemPrincipal.kind,
        roles: ws.systemPrincipal.roles,
      });
      ws.api.register({
        id: 'smoke.status',
        method: 'GET',
        path: '/projects/:projectId/status',
        requireAuth: true,
        permission: { scope: 'project', action: 'read', projectIdParam: 'projectId' },
        handler: (req) => ({
          projectId: req.params['projectId'],
          actor: req.principal?.id,
        }),
      });
      const apiRes = await ws.api.dispatch({
        method: 'GET',
        path: `/projects/${project.id}/status`,
        headers: { authorization: `Bearer ${session.token}` },
      });

      const prodDeploy = await ws.deployments.deploy({
        projectId: project.id,
        targetId: 'prod',
        artifactId: build.artifact!.id,
        principal: ws.systemPrincipal,
      });
      const prodHealth = await ws.deployments.checkHealthAsync(prodDeploy.id);
      const rolledBack = await ws.deployments.rollback({
        deploymentId: prodDeploy.id,
        principal: ws.systemPrincipal,
        reason: 'E2E smoke verification',
      });

      const archived = await ws.projects.archive(project.id, { principal: ws.systemPrincipal });
      const restored = await ws.projects.restore(project.id, { principal: ws.systemPrincipal });

      let valdevraBlocked = false;
      try {
        ws.frameworks.require('valdevra-js').planBuild(project.name);
      } catch (err) {
        valdevraBlocked = err instanceof ValdevraFrameworkUnavailableError;
      }

      const wf = await ws.workflows.run(
        {
          id: 'wf-smoke',
          name: 'Smoke Workflow',
          steps: [
            {
              kind: 'task',
              id: 'ai-step',
              name: 'AI Stream Summary',
              run: async ({ state }) => {
                let streamed = '';
                for await (const chunk of ws.ai.get().streamComplete({
                  messages: [{ role: 'user', content: 'Verify workspace' }],
                })) {
                  streamed += chunk.delta;
                }
                state['reply'] = streamed;
              },
            },
          ],
        },
        {} as Record<string, unknown>,
      );

      ws.runtime.registerCommand('smoke-dev', () => ({ url: 'http://127.0.0.1:4173' }));
      const proc = await ws.runtime.startProcess({
        id: 'smoke-proc',
        projectId: project.id,
        name: 'Smoke Server',
        target: 'node',
        command: 'smoke-dev',
        port: 4173,
        principal: ws.systemPrincipal,
      });
      const procStopped = await ws.runtime.stopProcess(proc.id, ws.systemPrincipal);
      const trackedRuns = ws.workflows.listRuns().length;

      ws.agents.register({
        id: 'smoke-agent',
        name: 'Smoke Agent',
        role: 'verifier',
        type: 'custom',
        allowedTools: [],
        handler: () => ({ output: 'agent-ok' }),
      });
      const agentRun = await ws.agentRuntime.run({
        agentId: 'smoke-agent',
        projectId: project.id,
        objective: 'Verify runtime',
        principal: ws.systemPrincipal,
      });

      if (
        project.status === 'active' &&
        techProfile.totalFiles === 3 &&
        build.ok &&
        prodGateBlockedDev &&
        apiRes.status === 200 &&
        prodDeploy.status === 'deployed' &&
        prodHealth.healthy &&
        rolledBack.status === 'rolled-back' &&
        archived.status === 'archived' &&
        restored.status === 'active' &&
        valdevraBlocked &&
        wf.status === 'completed' &&
        trackedRuns === 1 &&
        proc.status === 'running' &&
        procStopped.status === 'stopped' &&
        agentRun.status === 'completed' &&
        AUTONOMOUS_GENERATOR_STAGES.length === 30
      ) {
        setSmokeResult({
          ok: true,
          summary: `Verified 16-package ${VWS_IDENTITY.sdkReference} live in browser: session + ApiRouter (200), blueprint active, archive/restore ok, tech detector (${techProfile.languages.length} lang), artifact ${build.artifact?.checksum}, RBAC prod gate, async health & rollback verified, runtime process started/stopped, agent runtime ok, 30-stage generator catalog ready, Valdevra.js blocked, AI stream workflow tracked (${ws.studio.id}).`,
        });
      } else {
        setSmokeResult({ ok: false, summary: 'One or more full SDK assertions failed.' });
      }
    } catch (err) {
      setSmokeResult({
        ok: false,
        summary: err instanceof Error ? err.message : String(err),
      });
    } finally {
      await ws.dispose().catch(() => undefined);
      setRunningSmoke(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 lg:sticky lg:top-0 lg:h-screen bg-white border-r border-slate-200">
        <div className="h-16 px-4 flex items-center gap-2.5 border-b border-slate-200">
          <span
            className="h-8 w-8 rounded-md bg-slate-900 text-white font-mono text-[11px] font-semibold tracking-tight inline-flex items-center justify-center shrink-0"
            aria-hidden="true"
          >
            {VWS_IDENTITY.shortName}
          </span>
          <div className="min-w-0">
            <span className="block font-display text-sm font-bold tracking-tight text-slate-900 leading-tight truncate">
              {VWS_IDENTITY.sdkReference}
            </span>
            <span className="block text-[11px] text-slate-500 leading-tight truncate">
              Valdevra Web Studio
            </span>
          </div>
        </div>

        <nav aria-label="Primary sections" className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-sky-50 text-sky-700'
                    : 'text-slate-600 hover:bg-slate-100/70 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 text-xs text-slate-500">
          <div className="font-mono text-slate-600">{VWS_IDENTITY.identifier} · 16 Packages</div>
          <div className="mt-0.5 font-mono text-slate-700">v{VWS_IDENTITY.version} · ESM Workspace</div>
        </div>
      </aside>

      {/* Main Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="h-14 lg:h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <div className="lg:hidden flex items-center gap-2 min-w-0">
              <span
                className="h-7 w-7 rounded-md bg-slate-900 text-white font-mono text-[10px] font-semibold inline-flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                {VWS_IDENTITY.shortName}
              </span>
              <span className="font-display text-sm font-bold text-slate-900 whitespace-nowrap truncate">
                <span className="sm:hidden">{VWS_IDENTITY.sdkReference}</span>
                <span className="hidden sm:inline">{VWS_IDENTITY.fullName}</span>
              </span>
            </div>
            <nav aria-label="Breadcrumb" className="hidden lg:block text-sm text-slate-600 truncate">
              <span className="text-slate-400">{VWS_IDENTITY.sdkReference}</span>
              <span className="mx-2 text-slate-300" aria-hidden="true">/</span>
              <span className="font-medium text-slate-900">{currentNav.breadcrumb}</span>
            </nav>
          </div>

          <button
            type="button"
            onClick={handleRunFullSdkCheck}
            disabled={runningSmoke}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{runningSmoke ? 'Running VWS Check...' : 'Run VWS SDK Check'}</span>
          </button>
        </header>

        {/* Mobile Navigation Strip */}
        <nav
          aria-label="Mobile sections"
          className="lg:hidden bg-white border-b border-slate-200 px-3 py-2 flex items-center gap-1.5 overflow-x-auto"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  isActive
                    ? 'bg-sky-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Main Content */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-6">
          {smokeResult && (
            <div
              role="status"
              data-testid="foundation-check-banner"
              className={`px-4 py-3 rounded-lg border text-xs font-mono flex items-start justify-between gap-4 ${
                smokeResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <span className="min-w-0 break-words">{smokeResult.summary}</span>
              <button
                type="button"
                onClick={() => setSmokeResult(null)}
                aria-label="Dismiss check result"
                className="text-xs font-sans font-medium underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {activeTab === 'overview' && <OverviewView />}
          {activeTab === 'core' && <CoreEngineView />}
          {activeTab === 'projects' && <SecurityProjectsView />}
          {activeTab === 'execution' && <ExecutionWorkflowView />}
          {activeTab === 'agents' && <AgentsGeneratorView />}
          {activeTab === 'configuration' && <ConfigurationView />}
          {activeTab === 'utilities' && <UtilitiesView />}
          {activeTab === 'docs' && <DocsView />}
        </main>
      </div>
    </div>
  );
}
