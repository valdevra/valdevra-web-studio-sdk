import type { LogLevel } from '@valdevra/types';
import { createStudio, MemoryLogTransport, type StudioInstance } from '@valdevra/core';
import {
  AuthorizationEngine,
  createSystemPrincipal,
  type SecurityPrincipal,
} from '@valdevra/security';
import { SessionManager } from '@valdevra/authentication';
import { ApiRouter } from '@valdevra/api';
import { EventBus, HookManager, STANDARD_HOOK_POINTS } from '@valdevra/events';
import {
  InMemoryDatabaseAdapter,
  InMemoryStorageAdapter,
  MigrationRunner,
  type DatabaseAdapter,
  type StorageAdapter,
} from '@valdevra/infrastructure';
import {
  CapabilityRegistry,
  ExtensionRegistry,
  ModuleRegistry,
  PluginHost,
  ProjectManager,
  type ProjectRecord,
  type ProjectTechnologyInfo,
} from '@valdevra/projects';
import {
  createDefaultLanguageRegistry,
  createDefaultPackageManagerRegistry,
  FrameworkRegistry,
  NextJsAdapter,
  NodeJsAdapter,
  ReactViteAdapter,
  TechnologyDetector,
  ToolchainRegistry,
  ValdevraFrameworkAdapter,
  type LanguageRegistry,
  type PackageManagerRegistry,
} from '@valdevra/frameworks';
import {
  BlueprintEngine,
  GeneratorEngine,
  type BlueprintApplyReport,
} from '@valdevra/generator';
import {
  ArtifactRegistry,
  BuildEngine,
  DeploymentEngine,
  EnvironmentManager,
  ExecutionProviderRegistry,
  RuntimeManager,
  SandboxManager,
} from '@valdevra/execution';
import {
  AgentRegistry,
  AgentRuntime,
  AgentSessionManager,
  AiRegistry,
  ApprovalManager,
  ContextManager,
  ContractTestAiProvider,
  InMemoryAgentArtifactStore,
  InMemoryKnowledgeRetriever,
  InMemoryMemoryStore,
  InMemoryScopedMemoryStore,
  InMemoryToolCredentialProvider,
  ModelRouter,
  PlanningEngine,
  ToolBroker,
  ToolsetRegistry,
  type AgentArtifactStore,
  type MemoryStore,
  type ScopedMemoryStore,
} from '@valdevra/ai';
import {
  DatabaseCheckpointStore,
  WorkflowEngine,
  type WorkflowCheckpointStore,
} from '@valdevra/workflows';
import { AutonomousAppGenerator } from './autonomous-generator.ts';

export interface StudioWorkspaceOptions {
  readonly name?: string;
  readonly logLevel?: LogLevel;
  readonly storage?: StorageAdapter;
  readonly database?: DatabaseAdapter;
  readonly systemPrincipal?: SecurityPrincipal;
  readonly useDatabaseCheckpoints?: boolean;
  readonly checkpointStore?: WorkflowCheckpointStore;
}

export interface StudioWorkspace {
  readonly studio: StudioInstance;
  readonly logs: MemoryLogTransport;
  readonly authorization: AuthorizationEngine;
  readonly sessions: SessionManager;
  readonly api: ApiRouter;
  readonly events: EventBus;
  readonly hooks: HookManager;
  readonly storage: StorageAdapter;
  readonly database: DatabaseAdapter;
  readonly migrations: MigrationRunner;
  readonly projects: ProjectManager;
  readonly capabilities: CapabilityRegistry;
  readonly modules: ModuleRegistry;
  readonly plugins: PluginHost;
  readonly extensions: ExtensionRegistry;
  readonly frameworks: FrameworkRegistry;
  readonly languages: LanguageRegistry;
  readonly toolchains: ToolchainRegistry;
  readonly packageManagers: PackageManagerRegistry;
  readonly technology: TechnologyDetector;
  readonly generator: GeneratorEngine;
  readonly blueprints: BlueprintEngine;
  readonly runtime: RuntimeManager;
  readonly executionProviders: ExecutionProviderRegistry;
  readonly sandbox: SandboxManager;
  readonly environments: EnvironmentManager;
  readonly artifacts: ArtifactRegistry;
  readonly build: BuildEngine;
  readonly deployments: DeploymentEngine;
  readonly ai: AiRegistry;
  readonly modelRouter: ModelRouter;
  readonly memory: MemoryStore;
  readonly tools: ToolBroker;
  readonly toolsets: ToolsetRegistry;
  readonly agentCredentials: InMemoryToolCredentialProvider;
  readonly agents: AgentRegistry;
  readonly agentSessions: AgentSessionManager;
  readonly agentMemory: ScopedMemoryStore;
  readonly agentArtifacts: AgentArtifactStore;
  readonly agentContext: ContextManager;
  readonly agentApprovals: ApprovalManager;
  readonly agentRuntime: AgentRuntime;
  readonly planner: PlanningEngine;
  readonly knowledge: InMemoryKnowledgeRetriever;
  readonly autonomousGenerator: AutonomousAppGenerator;
  readonly workflows: WorkflowEngine;
  readonly systemPrincipal: SecurityPrincipal;
  start(): Promise<void>;
  dispose(): Promise<void>;
  createProject(input: {
    readonly id?: string;
    readonly name: string;
    readonly description?: string;
    readonly blueprintId?: string;
    readonly framework?: string;
    readonly projectType?: string;
    readonly languages?: readonly string[];
    readonly technology?: Partial<ProjectTechnologyInfo>;
    readonly tags?: readonly string[];
    readonly initialFiles?: Readonly<Record<string, string>>;
    readonly principal?: SecurityPrincipal;
  }): Promise<{
    readonly project: ProjectRecord;
    readonly blueprintReport?: BlueprintApplyReport;
  }>;
}

export function createStudioWorkspace(
  options: StudioWorkspaceOptions = {},
): StudioWorkspace {
  const logs = new MemoryLogTransport(500);
  const systemPrincipal = options.systemPrincipal ?? createSystemPrincipal('workspace-system');
  const authorization = new AuthorizationEngine();
  const sessions = new SessionManager();
  const api = new ApiRouter({ authorization, sessions });
  const events = new EventBus();
  const hooks = new HookManager({ authorization });

  const studio = createStudio({
    name: options.name ?? 'vws-workspace',
    logLevel: options.logLevel ?? 'info',
    transports: [logs],
    hooks: {
      onBeforeInitialize: async () => {
        await hooks.execute(STANDARD_HOOK_POINTS.SDK.BEFORE_INIT, { name: options.name ?? 'vws-workspace' }, { principal: systemPrincipal });
      },
      onAfterInitialize: async () => {
        await hooks.execute(STANDARD_HOOK_POINTS.SDK.AFTER_INIT, { studioId: studio.id }, { principal: systemPrincipal });
      },
      onBeforeStart: async () => {
        await hooks.execute(STANDARD_HOOK_POINTS.SDK.BEFORE_START, { studioId: studio.id }, { principal: systemPrincipal });
      },
      onAfterStart: async () => {
        await hooks.execute(STANDARD_HOOK_POINTS.SDK.AFTER_START, { studioId: studio.id }, { principal: systemPrincipal });
      },
      onBeforeStop: async () => {
        await hooks.execute(STANDARD_HOOK_POINTS.SDK.BEFORE_STOP, { studioId: studio.id }, { principal: systemPrincipal });
      },
      onAfterStop: async () => {
        await hooks.execute(STANDARD_HOOK_POINTS.SDK.AFTER_STOP, { studioId: studio.id }, { principal: systemPrincipal });
      },
    },
  });

  const storage = options.storage ?? new InMemoryStorageAdapter();
  const database =
    options.database ??
    new InMemoryDatabaseAdapter({ authorization, principal: systemPrincipal });
  const migrations = new MigrationRunner(database);

  const projects = new ProjectManager({
    storage,
    authorization,
    defaultPrincipal: systemPrincipal,
    events,
    hooks,
    logger: studio.logger.child('projects'),
  });

  const capabilities = new CapabilityRegistry({ events, hooks });
  capabilities.register({
    id: 'core:telemetry',
    name: 'Telemetry & Health',
    version: '1.0.0',
    description: 'Baseline health endpoint and structured log wiring.',
  });
  capabilities.register({
    id: 'security:rbac',
    name: 'RBAC Guards',
    version: '1.0.0',
    description: 'Role-based authorization middleware wiring.',
    dependencies: ['core:telemetry'],
  });
  capabilities.register({
    id: 'ui:workspace',
    name: 'Workspace UI Shell',
    version: '1.0.0',
    description: 'Frontend dashboard shell capability.',
    dependencies: ['core:telemetry'],
  });
  capabilities.register({
    id: 'content:collections',
    name: 'Content Collections',
    version: '1.0.0',
    description: 'Structured markdown/CMS collections.',
  });
  capabilities.register({
    id: 'commerce:catalog',
    name: 'Commerce Catalog',
    version: '1.0.0',
    description: 'Product catalog and storefront cart contract wiring.',
    dependencies: ['core:telemetry'],
  });
  capabilities.register({
    id: 'marketing:pages',
    name: 'Marketing Pages & SEO',
    version: '1.0.0',
    description: 'Landing pages and structured metadata conventions.',
    dependencies: ['content:collections'],
  });

  const modules = new ModuleRegistry({ authorization, events });
  const plugins = new PluginHost({
    authorization,
    events,
    hooks,
    logger: studio.logger.child('plugins'),
  });
  const extensions = new ExtensionRegistry();

  const frameworks = new FrameworkRegistry();
  frameworks.register(new ReactViteAdapter());
  frameworks.register(new NextJsAdapter());
  frameworks.register(new NodeJsAdapter());
  frameworks.register(new ValdevraFrameworkAdapter());
  const languages = createDefaultLanguageRegistry();
  const toolchains = new ToolchainRegistry();
  const packageManagers = createDefaultPackageManagerRegistry();
  const technology = new TechnologyDetector({ languages, frameworks, packageManagers });

  const generator = new GeneratorEngine();
  const blueprints = new BlueprintEngine();

  const runtime = new RuntimeManager(authorization);
  const executionProviders = new ExecutionProviderRegistry();
  const sandbox = new SandboxManager(authorization);
  const environments = new EnvironmentManager({ authorization });
  const artifacts = new ArtifactRegistry(storage);
  const build = new BuildEngine(artifacts, [
    {
      name: 'validate-project-files',
      run: ({ files, log }) => {
        if (files.length === 0) {
          throw new Error('Cannot build an empty project.');
        }
        log(`Validated ${files.length} workspace file(s).`);
      },
    },
  ]);
  const deployments = new DeploymentEngine({ authorization, artifacts });

  const ai = new AiRegistry();
  ai.register(new ContractTestAiProvider(), { setAsDefault: true });
  const modelRouter = new ModelRouter(ai);
  const memory: MemoryStore = new InMemoryMemoryStore();
  const agentCredentials = new InMemoryToolCredentialProvider();
  const tools = new ToolBroker(authorization, { credentials: agentCredentials });
  const toolsets = new ToolsetRegistry(tools);
  const agents = new AgentRegistry();
  const agentSessions = new AgentSessionManager();
  const agentMemory: ScopedMemoryStore = new InMemoryScopedMemoryStore();
  const agentArtifacts: AgentArtifactStore = new InMemoryAgentArtifactStore();
  const agentContext = new ContextManager();
  const agentApprovals = new ApprovalManager();
  const planner = new PlanningEngine();
  const knowledge = new InMemoryKnowledgeRetriever();
  const agentRuntime = new AgentRuntime({
    registry: agents,
    ai,
    tools,
    sessions: agentSessions,
    approvals: agentApprovals,
    modelRouter,
    memory: agentMemory,
    context: agentContext,
    onEvent: (event) => {
      void events.emit(`agent:${event.type}`, event, { source: `agent:${event.agentId}` });
    },
  });
  const autonomousGenerator = new AutonomousAppGenerator({
    projects,
    capabilities,
    generator,
    blueprints,
    frameworks,
    technology,
    build,
    authorization,
    planner,
    approvals: agentApprovals,
    knowledge,
    agentRuntime,
    memory: agentMemory,
    events,
    hooks,
  });
  const checkpointStore =
    options.checkpointStore ??
    (options.useDatabaseCheckpoints ? new DatabaseCheckpointStore(database) : undefined);
  const workflows = new WorkflowEngine({
    ...(checkpointStore ? { checkpointStore } : {}),
    events,
  });

  return {
    studio,
    logs,
    authorization,
    sessions,
    api,
    events,
    hooks,
    storage,
    database,
    migrations,
    projects,
    capabilities,
    modules,
    plugins,
    extensions,
    frameworks,
    languages,
    toolchains,
    packageManagers,
    technology,
    generator,
    blueprints,
    runtime,
    executionProviders,
    sandbox,
    environments,
    artifacts,
    build,
    deployments,
    ai,
    modelRouter,
    memory,
    tools,
    toolsets,
    agentCredentials,
    agents,
    agentSessions,
    agentMemory,
    agentArtifacts,
    agentContext,
    agentApprovals,
    agentRuntime,
    planner,
    knowledge,
    autonomousGenerator,
    workflows,
    systemPrincipal,
    async start(): Promise<void> {
      await studio.initialize();
      await database.connect();
      await studio.start();
    },
    async dispose(): Promise<void> {
      const errors: unknown[] = [];
      const steps: Array<() => Promise<void> | void> = [
        async () => {
          agents.disposeAll();
        },
        async () => {
          await toolsets.disposeAll();
        },
        async () => {
          await runtime.shutdownAll(systemPrincipal);
        },
        async () => {
          await executionProviders.disposeAll();
        },
        async () => {
          if (studio.state === 'running') {
            await studio.stop();
          }
        },
        async () => {
          await database.disconnect();
        },
        async () => {
          await studio.dispose();
        },
      ];
      for (const step of steps) {
        try {
          await step();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, 'Multiple errors occurred while disposing StudioWorkspace.');
      }
    },
    async createProject(input) {
      const principal = input.principal ?? systemPrincipal;
      const bp = input.blueprintId ? blueprints.compose(input.blueprintId) : undefined;
      const created = await projects.create(
        {
          ...(input.id !== undefined ? { id: input.id } : {}),
          name: input.name,
          ...(input.description !== undefined ? { description: input.description } : {}),
          framework: input.framework ?? bp?.framework ?? 'react-vite',
          ...(input.projectType !== undefined ? { projectType: input.projectType } : {}),
          ...(input.languages !== undefined ? { languages: input.languages } : {}),
          ...(input.technology !== undefined ? { technology: input.technology } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.initialFiles !== undefined ? { initialFiles: input.initialFiles } : {}),
        },
        { principal },
      );
      try {
        let blueprintReport: BlueprintApplyReport | undefined;
        if (input.blueprintId) {
          blueprintReport = await blueprints.applyToProject(input.blueprintId, created.id, {
            projectManager: projects,
            capabilityRegistry: capabilities,
            generator,
            principal,
          });
        }
        const initialized = await projects.initialize(created.id, { principal });
        return {
          project: initialized,
          ...(blueprintReport ? { blueprintReport } : {}),
        };
      } catch (error) {
        await projects.delete(created.id, { principal: systemPrincipal }).catch(() => undefined);
        throw error;
      }
    },
  };
}

export type VwsWorkspaceOptions = StudioWorkspaceOptions;
export type VwsWorkspace = StudioWorkspace;
export const createVwsWorkspace = createStudioWorkspace;
