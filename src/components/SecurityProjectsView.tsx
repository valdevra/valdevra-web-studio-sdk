import { useRef, useState } from 'react';
import type { PermissionScope } from '@valdevra/types';
import { createId, safeJsonParse } from '@valdevra/utilities';
import {
  AuthorizationEngine,
  DEFAULT_ROLES,
  createSystemPrincipal,
  type AuditEntry,
  type AuthorizationDecision,
  type SecurityPrincipal,
} from '@valdevra/security';
import {
  InMemoryCredentialAuthProvider,
  SessionManager,
  type AuthSession,
} from '@valdevra/authentication';
import { ApiRouter } from '@valdevra/api';
import { EventBus } from '@valdevra/events';
import { InMemoryStorageAdapter } from '@valdevra/infrastructure';
import {
  CapabilityRegistry,
  PluginHost,
  ProjectManager,
  type ProjectRecord,
} from '@valdevra/projects';
import { BlueprintEngine, GeneratorEngine } from '@valdevra/generator';
import {
  FrameworkRegistry,
  NextJsAdapter,
  NodeJsAdapter,
  ReactViteAdapter,
  TechnologyDetector,
  createDefaultLanguageRegistry,
  createDefaultPackageManagerRegistry,
  type TechnologyProfile,
} from '@valdevra/frameworks';

interface TechPreset {
  readonly id: string;
  readonly label: string;
  readonly files: readonly string[];
  readonly packageJson?: {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
  };
  readonly manifests?: Readonly<Record<string, string>>;
}

const TECH_PRESETS: readonly TechPreset[] = [
  {
    id: 'python-fastapi',
    label: 'Python FastAPI',
    files: ['pyproject.toml', 'poetry.lock', 'app/main.py', 'app/routes.py', 'tests/test_health.py', 'Dockerfile'],
  },
  {
    id: 'rust-cargo',
    label: 'Rust Cargo CLI',
    files: ['Cargo.toml', 'Cargo.lock', 'src/main.rs', 'src/cli.rs', '.github/workflows/ci.yml'],
    manifests: {
      'Cargo.toml': '[package]\nname = "valdevra-cli"\nversion = "0.1.0"\n[dependencies]\nclap = "4.5"\nserde = { version = "1.0" }\n',
    },
  },
  {
    id: 'go-docker',
    label: 'Go + Docker Service',
    files: ['go.mod', 'go.sum', 'cmd/api/main.go', 'cmd/api/main_test.go', 'Dockerfile', 'docker-compose.yml'],
    manifests: {
      'go.mod': 'module example.com/gateway\nrequire (\n  github.com/go-chi/chi/v5 v5.1.0\n)\n',
    },
  },
  {
    id: 'nextjs-ts',
    label: 'Next.js + TypeScript',
    files: ['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'next.config.mjs', 'app/page.tsx', 'app/layout.tsx', 'vitest.config.ts'],
    packageJson: {
      dependencies: { next: '^15.1.0', react: '^19.0.1', 'react-dom': '^19.0.1' },
      devDependencies: { typescript: '^5.7.0', vitest: '^2.1.0' },
    },
  },
  {
    id: 'java-maven',
    label: 'Java Maven Service',
    files: ['pom.xml', 'src/main/java/com/acme/App.java', 'src/main/resources/application.properties', 'Dockerfile'],
  },
];

const PERMISSION_SCOPES: readonly PermissionScope[] = [
  'project',
  'file',
  'module',
  'plugin',
  'tool',
  'database',
  'runtime',
  'deployment',
];

export function SecurityProjectsView() {
  const authRef = useRef<AuthorizationEngine | null>(null);
  const projectStackRef = useRef<{
    pm: ProjectManager;
    caps: CapabilityRegistry;
    generator: GeneratorEngine;
    blueprints: BlueprintEngine;
    plugins: PluginHost;
    events: EventBus;
    sys: SecurityPrincipal;
  } | null>(null);

  const authStackRef = useRef<{
    credentials: InMemoryCredentialAuthProvider;
    sessions: SessionManager;
    router: ApiRouter;
    viewerSecret: string;
    adminSecret: string;
  } | null>(null);

  if (!authRef.current) {
    authRef.current = new AuthorizationEngine();
  }
  if (!authStackRef.current) {
    const credentials = new InMemoryCredentialAuthProvider();
    const viewerSecret = createId('demo');
    const adminSecret = createId('demo');
    credentials.registerAccount('viewer@valdevra.dev', viewerSecret, {
      id: 'usr_viewer',
      email: 'viewer@valdevra.dev',
      displayName: 'Viewer Account',
      kind: 'user',
      roles: ['viewer'],
      projectScopes: ['prj_alpha'],
    });
    credentials.registerAccount('admin@valdevra.dev', adminSecret, {
      id: 'usr_admin',
      email: 'admin@valdevra.dev',
      displayName: 'Admin Account',
      kind: 'user',
      roles: ['admin'],
    });
    const sessions = new SessionManager();
    sessions.registerProvider(credentials);
    const router = new ApiRouter({ authorization: authRef.current, sessions });
    router.register({
      id: 'project.info',
      method: 'GET',
      path: '/projects/:projectId/info',
      requireAuth: true,
      permission: { scope: 'project', action: 'read', projectIdParam: 'projectId' },
      handler: (req) => ({
        ok: true,
        projectId: req.params['projectId'],
        principal: req.principal?.id,
      }),
    });
    router.register({
      id: 'project.deploy',
      method: 'POST',
      path: '/projects/:projectId/deploy',
      requireAuth: true,
      permission: { scope: 'deployment', action: 'deploy', projectIdParam: 'projectId' },
      rateLimit: { maxRequests: 5, windowMs: 60_000 },
      handler: (req) => ({
        ok: true,
        deployedProject: req.params['projectId'],
        approvedBy: req.principal?.id,
      }),
    });
    authStackRef.current = { credentials, sessions, router, viewerSecret, adminSecret };
  }
  if (!projectStackRef.current) {
    const sys = createSystemPrincipal('workbench-system');
    const events = new EventBus();
    const storage = new InMemoryStorageAdapter();
    const pm = new ProjectManager({
      storage,
      authorization: authRef.current,
      defaultPrincipal: sys,
      events,
    });
    const caps = new CapabilityRegistry({ events });
    caps.register({ id: 'core:telemetry', name: 'Telemetry', version: '1.0.0', description: 'Baseline telemetry' });
    caps.register({
      id: 'security:rbac',
      name: 'RBAC Guards',
      version: '1.0.0',
      description: 'Auth policy guards',
      dependencies: ['core:telemetry'],
    });
    caps.register({
      id: 'ui:workspace',
      name: 'UI Shell',
      version: '1.0.0',
      description: 'Dashboard shell',
      dependencies: ['core:telemetry'],
    });
    caps.register({ id: 'content:collections', name: 'Collections', version: '1.0.0', description: 'CMS models' });
    caps.register({
      id: 'commerce:catalog',
      name: 'Commerce Catalog',
      version: '1.0.0',
      description: 'Storefront catalog and cart',
      dependencies: ['core:telemetry'],
    });
    caps.register({
      id: 'marketing:pages',
      name: 'Marketing Pages',
      version: '1.0.0',
      description: 'Landing pages and SEO',
      dependencies: ['content:collections'],
    });

    const plugins = new PluginHost({ authorization: authRef.current, events });
    plugins.register({
      id: 'route-analyzer',
      name: 'Route Analyzer',
      version: '1.0.0',
      permissions: ['file:read'],
      execute: (_input, ctx) => ({
        projectId: ctx.projectId,
        scopedTo: ctx.pluginPrincipal.projectScopes,
        status: 'inspected',
      }),
    });

    projectStackRef.current = {
      pm,
      caps,
      generator: new GeneratorEngine(),
      blueprints: new BlueprintEngine(),
      plugins,
      events,
      sys,
    };
  }

  const [roleName, setRoleName] = useState<string>('developer');
  const [scope, setScope] = useState<PermissionScope>('deployment');
  const [action, setAction] = useState<string>('deploy');
  const [targetProjectId, setTargetProjectId] = useState<string>('prj_alpha');
  const [scopedOnly, setScopedOnly] = useState<boolean>(false);
  const [decision, setDecision] = useState<AuthorizationDecision | null>(null);
  const [auditLog, setAuditLog] = useState<readonly AuditEntry[]>([]);

  const [newProjectName, setNewProjectName] = useState('Customer Billing Portal');
  const [blueprintId, setBlueprintId] = useState('saas-dashboard');
  const [projectsList, setProjectsList] = useState<readonly ProjectRecord[]>([]);
  const [selectedFiles, setSelectedFiles] = useState<Readonly<Record<string, string>>>({});
  const [projectStatusMsg, setProjectStatusMsg] = useState<string>(
    'Generate a project from a composable blueprint to inspect its isolated ProjectFilesystem and plugin execution.',
  );

  const [loginEmail, setLoginEmail] = useState<'viewer@valdevra.dev' | 'admin@valdevra.dev'>(
    'viewer@valdevra.dev',
  );
  const [activeSession, setActiveSession] = useState<AuthSession | null>(null);
  const [apiRouteChoice, setApiRouteChoice] = useState<'read' | 'deploy'>('deploy');
  const [apiResponseText, setApiResponseText] = useState<string | null>(null);

  const techDetectorRef = useRef<{
    detector: TechnologyDetector;
    languageCount: number;
    pmCount: number;
  } | null>(null);
  if (!techDetectorRef.current) {
    const languages = createDefaultLanguageRegistry();
    const packageManagers = createDefaultPackageManagerRegistry();
    const frameworks = new FrameworkRegistry();
    frameworks.register(new ReactViteAdapter());
    frameworks.register(new NextJsAdapter());
    frameworks.register(new NodeJsAdapter());
    techDetectorRef.current = {
      detector: new TechnologyDetector({ languages, frameworks, packageManagers }),
      languageCount: languages.list().length,
      pmCount: packageManagers.list().length,
    };
  }
  const [techPresetId, setTechPresetId] = useState<string>('python-fastapi');
  const [techProfile, setTechProfile] = useState<TechnologyProfile | null>(null);

  const handleInspectTechnology = async () => {
    const { detector } = techDetectorRef.current!;
    if (techPresetId === 'current-project' && Object.keys(selectedFiles).length > 0) {
      let pkgJson: TechPreset['packageJson'];
      const rawPkg = selectedFiles['package.json'];
      if (rawPkg) {
        const parsed = safeJsonParse<TechPreset['packageJson']>(rawPkg);
        pkgJson = parsed.ok ? parsed.value : undefined;
      }
      const profile = await detector.detect({
        files: Object.keys(selectedFiles),
        ...(pkgJson ? { packageJson: pkgJson } : {}),
        readFile: (filePath) => selectedFiles[filePath],
      });
      setTechProfile(profile);
      return;
    }
    const preset = TECH_PRESETS.find((p) => p.id === techPresetId) ?? TECH_PRESETS[0]!;
    const profile = await detector.detect({
      files: preset.files,
      ...(preset.packageJson ? { packageJson: preset.packageJson } : {}),
      ...(preset.manifests ? { readFile: (filePath) => preset.manifests?.[filePath] } : {}),
    });
    setTechProfile(profile);
  };

  const handleSignInSession = async () => {
    const { sessions, viewerSecret, adminSecret } = authStackRef.current!;
    const secret = loginEmail === 'admin@valdevra.dev' ? adminSecret : viewerSecret;
    try {
      const session = await sessions.signInWithCredentials('in-memory-credentials', {
        identifier: loginEmail,
        secret,
      });
      setActiveSession(session);
      setApiResponseText(
        `Issued session ${session.sessionId} for ${session.subject.id} (${session.subject.roles.join(', ')}).`,
      );
    } catch (err) {
      setApiResponseText(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeSession = () => {
    if (!activeSession) return;
    authStackRef.current!.sessions.revokeSession(activeSession.sessionId);
    setApiResponseText(`Revoked session ${activeSession.sessionId}; Bearer token will now fail with 401.`);
  };

  const handleDispatchApi = async () => {
    const { router } = authStackRef.current!;
    const headers: Record<string, string> = activeSession
      ? { authorization: `Bearer ${activeSession.token}` }
      : {};
    const res =
      apiRouteChoice === 'read'
        ? await router.dispatch({ method: 'GET', path: '/projects/prj_alpha/info', headers })
        : await router.dispatch({ method: 'POST', path: '/projects/prj_alpha/deploy', headers });
    setAuditLog(authRef.current!.getAuditLog());
    setApiResponseText(`HTTP ${res.status} · ${JSON.stringify(res.body)}`);
  };

  const handleEvaluateRbac = () => {
    const engine = authRef.current!;
    const principal: SecurityPrincipal = {
      id: `actor_${roleName}`,
      kind: roleName === 'agent' ? 'agent' : roleName === 'plugin-sandbox' ? 'plugin' : 'user',
      roles: [roleName],
      ...(scopedOnly ? { projectScopes: ['prj_alpha'] } : {}),
    };
    const res = engine.evaluate({
      principal,
      scope,
      action,
      projectId: targetProjectId,
    });
    setDecision(res);
    setAuditLog(engine.getAuditLog());
  };

  const handleCreateBlueprintProject = async () => {
    const stack = projectStackRef.current!;
    try {
      const composed = stack.blueprints.compose(blueprintId);
      const created = await stack.pm.create(
        {
          name: newProjectName.trim() || 'Untitled App',
          framework: composed.framework,
        },
        { principal: stack.sys },
      );
      const projectFs = stack.pm.getFilesystem(created.id);
      let watchEventCount = 0;
      const stopWatching = projectFs.watch(() => {
        watchEventCount += 1;
      });
      let report;
      let initialized;
      try {
        report = await stack.blueprints.applyToProject(
          blueprintId,
          created.id,
          {
            projectManager: stack.pm,
            capabilityRegistry: stack.caps,
            generator: stack.generator,
            principal: stack.sys,
          },
        );
        initialized = await stack.pm.initialize(created.id, { principal: stack.sys });
      } finally {
        stopWatching();
      }
      await stack.plugins.install(initialized.id, 'route-analyzer', stack.sys);
      const pluginRes = await stack.plugins.execute(initialized.id, 'route-analyzer', {}, stack.sys);
      const snapshot = await projectFs.snapshotFiles({ principal: stack.sys });

      setProjectsList(stack.pm.list({ principal: stack.sys }));
      setSelectedFiles(snapshot);
      setAuditLog(authRef.current!.getAuditLog());
      setProjectStatusMsg(
        `Project "${initialized.name}" active (${initialized.framework}, runtime: ${initialized.technology?.runtime ?? 'browser'}, capabilities: ${report.enabledCapabilities.join(', ')}). Watch events: ${watchEventCount}. Isolated plugin result: ${pluginRes.ok ? 'ok' : 'failed'}.`,
      );
    } catch (err) {
      setProjectStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleArchiveProject = async (project: ProjectRecord) => {
    const stack = projectStackRef.current!;
    try {
      const updated =
        project.status === 'archived'
          ? await stack.pm.restore(project.id, { principal: stack.sys })
          : await stack.pm.archive(project.id, { principal: stack.sys });
      setProjectsList(stack.pm.list({ principal: stack.sys }));
      setAuditLog(authRef.current!.getAuditLog());
      setProjectStatusMsg(`Project "${updated.name}" is now ${updated.status}.`);
    } catch (err) {
      setProjectStatusMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-8">
      {/* RBAC & Authorization Engine */}
      <section aria-labelledby="rbac-heading" className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div>
          <h1 id="rbac-heading" className="text-lg font-semibold text-slate-900">
            Security RBAC &amp; Policy Evaluator (<span className="font-mono">@valdevra/security</span>)
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Test role inheritance, project boundary enforcement, and automatic audit logging across SDK scopes.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label htmlFor="rbac-role" className="block text-xs font-medium text-slate-600 mb-1.5">
              Principal Role
            </label>
            <select
              id="rbac-role"
              value={roleName}
              onChange={(e) => setRoleName(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              {DEFAULT_ROLES.map((r) => (
                <option key={r.name} value={r.name}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rbac-scope" className="block text-xs font-medium text-slate-600 mb-1.5">
              Permission Scope
            </label>
            <select
              id="rbac-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as PermissionScope)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              {PERMISSION_SCOPES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rbac-action" className="block text-xs font-medium text-slate-600 mb-1.5">
              Action
            </label>
            <select
              id="rbac-action"
              value={action}
              onChange={(e) => setAction(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              {['read', 'write', 'create', 'delete', 'execute', 'preview', 'deploy'].map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rbac-project" className="block text-xs font-medium text-slate-600 mb-1.5">
              Target Project Boundary
            </label>
            <select
              id="rbac-project"
              value={targetProjectId}
              onChange={(e) => setTargetProjectId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="prj_alpha">prj_alpha</option>
              <option value="prj_beta">prj_beta</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={scopedOnly}
              onChange={(e) => setScopedOnly(e.target.checked)}
              className="rounded border-slate-300"
            />
            Restrict principal <code className="font-mono text-xs">projectScopes</code> to <code className="font-mono text-xs">prj_alpha</code> only
          </label>
          <button
            type="button"
            onClick={handleEvaluateRbac}
            className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
          >
            Evaluate Permission
          </button>
        </div>

        {decision && (
          <div
            data-testid="rbac-decision-banner"
            className={`p-3.5 rounded-lg border text-xs font-mono break-words ${
              decision.allowed
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {decision.allowed ? 'ALLOWED' : 'DENIED'} · {decision.reason}
          </div>
        )}
      </section>

      {/* Authentication Sessions & ApiRouter Guard */}
      <section aria-labelledby="auth-api-heading" className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div>
          <h2 id="auth-api-heading" className="text-base font-semibold text-slate-900">
            Session Authentication &amp; API Route Guards (<span className="font-mono">@valdevra/authentication</span> + <span className="font-mono">@valdevra/api</span>)
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Local in-browser <code className="font-mono">InMemoryCredentialAuthProvider</code> sandbox using ephemeral per-session passphrases (nothing is persisted or sent over the network). Issue a 256-bit random Bearer token, test route dispatch against <code className="font-mono">AuthorizationEngine</code> guards, or revoke a session to confirm <code className="font-mono">401 SESSION_REVOKED</code>.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="auth-account" className="block text-xs font-medium text-slate-600 mb-1.5">
              Credential Account
            </label>
            <select
              id="auth-account"
              value={loginEmail}
              onChange={(e) => setLoginEmail(e.target.value as 'viewer@valdevra.dev' | 'admin@valdevra.dev')}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="viewer@valdevra.dev">viewer@valdevra.dev (viewer, prj_alpha)</option>
              <option value="admin@valdevra.dev">admin@valdevra.dev (admin, global)</option>
            </select>
          </div>
          <div>
            <label htmlFor="api-route-select" className="block text-xs font-medium text-slate-600 mb-1.5">
              Protected API Endpoint
            </label>
            <select
              id="api-route-select"
              value={apiRouteChoice}
              onChange={(e) => setApiRouteChoice(e.target.value as 'read' | 'deploy')}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value="read">GET /projects/prj_alpha/info (project:read)</option>
              <option value="deploy">POST /projects/prj_alpha/deploy (deployment:deploy)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleSignInSession}
            className="px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Sign In &amp; Issue Token
          </button>
          <button
            type="button"
            onClick={handleDispatchApi}
            data-testid="dispatch-api-btn"
            className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap"
          >
            Dispatch API Request
          </button>
          {activeSession && (
            <button
              type="button"
              onClick={handleRevokeSession}
              data-testid="revoke-session-btn"
              className="px-4 py-2 text-sm font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              Revoke Active Session
            </button>
          )}
        </div>

        {apiResponseText && (
          <div
            data-testid="api-dispatch-banner"
            className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs font-mono text-slate-800 break-words"
          >
            {apiResponseText}
          </div>
        )}
      </section>

      {/* Project & Blueprint Generator */}
      <section aria-labelledby="projects-heading" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-5">
          <div>
            <h2 id="projects-heading" className="text-base font-semibold text-slate-900">
              Project, Blueprint &amp; Sandboxed Plugin Runner
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Creates a project via <code className="font-mono">@valdevra/projects</code>, applies composable templates via <code className="font-mono">@valdevra/generator</code>, and runs an isolated plugin.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label htmlFor="project-name-input" className="block text-xs font-medium text-slate-600 mb-1.5">
                Project Name
              </label>
              <input
                id="project-name-input"
                type="text"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="blueprint-select" className="block text-xs font-medium text-slate-600 mb-1.5">
                Composable Blueprint
              </label>
              <select
                id="blueprint-select"
                value={blueprintId}
                onChange={(e) => setBlueprintId(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="api-service">api-service (Node ESM Service)</option>
                <option value="saas-dashboard">saas-dashboard (extends api-service, React + Vite)</option>
                <option value="blog-cms">blog-cms (Next.js App Router)</option>
                <option value="ecommerce-store">ecommerce-store (extends blog-cms, Next.js Storefront)</option>
                <option value="business-site">business-site (React + Vite Marketing Site)</option>
              </select>
            </div>

            <button
              type="button"
              onClick={handleCreateBlueprintProject}
              className="w-full px-4 py-2 text-sm font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              Create Project &amp; Apply Blueprint
            </button>
          </div>

          <div
            data-testid="project-status-banner"
            className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 break-words"
          >
            {projectStatusMsg}
          </div>

          {projectsList.length > 0 && (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {projectsList.map((p) => (
                <div key={p.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{p.name}</div>
                    <div className="font-mono text-slate-500 break-words">
                      {p.framework} · {p.capabilities.join(', ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span
                      className={`font-mono whitespace-nowrap ${
                        p.status === 'archived' ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {p.status}
                    </span>
                    {(p.status === 'active' || p.status === 'archived') && (
                      <button
                        type="button"
                        onClick={() => handleToggleArchiveProject(p)}
                        data-testid={`toggle-archive-${p.id}`}
                        className="px-2.5 py-1 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                      >
                        {p.status === 'archived' ? 'Restore' : 'Archive'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Generated Filesystem Inspector */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Isolated ProjectFilesystem Output ({Object.keys(selectedFiles).length} files)
          </h2>
          {Object.keys(selectedFiles).length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
              Create a project on the left to inspect its traversal-safe virtual workspace files.
            </div>
          ) : (
            <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
              {Object.entries(selectedFiles).map(([path, content]) => (
                <div key={path} className="border border-slate-200 rounded-lg overflow-hidden">
                  <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 font-mono text-xs text-slate-700">
                    {path}
                  </div>
                  <pre className="p-3 text-xs font-mono text-slate-800 overflow-x-auto whitespace-pre-wrap">
                    {content}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Universal Technology Detector & Language Registry */}
      <section aria-labelledby="tech-detector-heading" className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <h2 id="tech-detector-heading" className="text-base font-semibold text-slate-900">
              Universal Technology Detector &amp; Language Registry (<span className="font-mono">@valdevra/frameworks/languages</span>)
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Inspect multi-language projects directly in the browser. Adapters declare exact capabilities and explicitly disclose when native compilation or package installs require an external execution provider.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap">
            {techDetectorRef.current.languageCount} languages · {techDetectorRef.current.pmCount} package managers
          </span>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="flex-1 min-w-0">
            <label htmlFor="tech-preset-select" className="block text-xs font-medium text-slate-600 mb-1.5">
              Project Preset to Inspect
            </label>
            <select
              id="tech-preset-select"
              value={techPresetId}
              onChange={(e) => setTechPresetId(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              {TECH_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
              {Object.keys(selectedFiles).length > 0 && (
                <option value="current-project">Inspect Current Project ({Object.keys(selectedFiles).length} files)</option>
              )}
            </select>
          </div>
          <button
            type="button"
            onClick={handleInspectTechnology}
            data-testid="inspect-tech-btn"
            className="px-4 py-2 text-sm font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
          >
            Inspect Technology Profile
          </button>
        </div>

        {techProfile && (
          <div data-testid="tech-profile-result" className="space-y-4">
            <div
              className={`px-4 py-3 rounded-lg border text-xs font-mono break-words tabular-nums ${
                techProfile.requiresExternalExecution
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              Files: {techProfile.totalFiles} · requiresExternalExecution: {String(techProfile.requiresExternalExecution)}
              {techProfile.externalExecutionReasons.length > 0
                ? ` — ${techProfile.externalExecutionReasons.join(' ')}`
                : ' — Browser-compatible assets only.'}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="font-semibold text-slate-900">Detected Languages</div>
                {techProfile.languages.length === 0 ? (
                  <p className="text-slate-500">None matched.</p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {techProfile.languages.map((lang) => (
                      <div key={lang.id} className="py-2 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-900">
                            {lang.displayName} ({lang.id})
                          </span>
                          <span className="font-mono text-slate-600 tabular-nums">
                            {lang.sourceFiles.length} src · {Math.round(lang.confidence * 100)}%
                          </span>
                        </div>
                        <div className="text-slate-600 leading-relaxed">
                          Detect/Inspect: {lang.capabilities.detect || lang.capabilities.inspectProject ? 'Yes' : 'No'} · Build/Execute in browser: {lang.capabilities.build || lang.capabilities.execute ? 'Yes' : 'No'} · External exec: {lang.capabilities.requiresExternalExecution ? 'Required' : 'Optional'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="border border-slate-200 rounded-lg p-4 space-y-2.5">
                <div className="font-semibold text-slate-900">Tooling, Manifests &amp; Signals</div>
                <dl className="divide-y divide-slate-100">
                  <div className="py-1.5 flex items-start justify-between gap-3">
                    <dt className="text-slate-500 shrink-0">Package managers</dt>
                    <dd className="font-mono text-slate-800 text-right break-words">
                      {techProfile.packageManagers.length > 0
                        ? techProfile.packageManagers.map((p) => p.id).join(', ')
                        : 'None'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex items-start justify-between gap-3">
                    <dt className="text-slate-500 shrink-0">Frameworks</dt>
                    <dd className="font-mono text-slate-800 text-right break-words">
                      {techProfile.frameworks.length > 0
                        ? techProfile.frameworks.map((f) => f.id).join(', ')
                        : 'None registered'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex items-start justify-between gap-3">
                    <dt className="text-slate-500 shrink-0">Build systems</dt>
                    <dd className="font-mono text-slate-800 text-right break-words">
                      {techProfile.buildSystems.length > 0 ? techProfile.buildSystems.join(', ') : 'None'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex items-start justify-between gap-3">
                    <dt className="text-slate-500 shrink-0">Testing tools</dt>
                    <dd className="font-mono text-slate-800 text-right break-words">
                      {techProfile.testingTools.length > 0 ? techProfile.testingTools.join(', ') : 'None'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex items-start justify-between gap-3">
                    <dt className="text-slate-500 shrink-0">Deployment configs</dt>
                    <dd className="font-mono text-slate-800 text-right break-words">
                      {techProfile.deploymentConfigs.length > 0 ? techProfile.deploymentConfigs.join(', ') : 'None'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex items-start justify-between gap-3">
                    <dt className="text-slate-500 shrink-0">Parsed dependencies</dt>
                    <dd className="font-mono text-slate-800 text-right tabular-nums">
                      {techProfile.manifests.reduce((sum, m) => sum + m.dependencies.length, 0)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            {(techProfile.unknownExtensions.length > 0 || techProfile.warnings.length > 0) && (
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1 break-words">
                {techProfile.warnings.map((warning) => (
                  <div key={warning}>{warning}</div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Audit Trail */}
      <section aria-labelledby="audit-heading" className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <h2 id="audit-heading" className="text-base font-semibold text-slate-900">
            Security Audit Trail ({auditLog.length} entries)
          </h2>
          <button
            type="button"
            onClick={() => {
              authRef.current!.clearAuditLog();
              setAuditLog([]);
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md hover:bg-slate-50"
          >
            Clear Audit Log
          </button>
        </div>
        {auditLog.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            Evaluate an authorization decision or generate a project to record audited security decisions.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 px-6">Principal</th>
                  <th className="py-2.5 px-4">Permission</th>
                  <th className="py-2.5 px-4">Project</th>
                  <th className="py-2.5 px-4">Decision</th>
                  <th className="py-2.5 px-6">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...auditLog].reverse().slice(0, 12).map((entry) => (
                  <tr key={entry.id}>
                    <td className="py-2.5 px-6 text-slate-900">{entry.principalId}</td>
                    <td className="py-2.5 px-4 text-slate-700">{entry.permission}</td>
                    <td className="py-2.5 px-4 text-slate-500">{entry.projectId ?? 'global'}</td>
                    <td className={`py-2.5 px-4 font-semibold ${entry.allowed ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {entry.allowed ? 'ALLOW' : 'DENY'}
                    </td>
                    <td className="py-2.5 px-6 font-sans text-slate-700">{entry.reason}</td>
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
