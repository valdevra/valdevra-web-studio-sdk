import type { ImplementationStatus, PackageDescriptor } from '@valdevra/types';
import { VWS_IDENTITY } from '@valdevra/valdevra-web-studio-sdk';

export interface PhaseRoadmapItem {
  readonly phase: number;
  readonly title: string;
  readonly scope: string;
  readonly status: ImplementationStatus;
  readonly deliverables: string;
}

export interface AdrEntry {
  readonly id: string;
  readonly title: string;
  readonly status: 'Accepted' | 'Deferred';
  readonly context: string;
  readonly decision: string;
  readonly consequences: string;
}

export interface RiskEntry {
  readonly id: string;
  readonly risk: string;
  readonly severity: 'High' | 'Medium' | 'Low';
  readonly mitigation: string;
  readonly owner: string;
}

export const SDK_PACKAGES: readonly PackageDescriptor[] = [
  {
    name: '@valdevra/types',
    version: VWS_IDENTITY.version,
    domain: 'Shared Foundations',
    phase: 1,
    status: 'implemented',
    purpose: 'Zero-dependency strict TypeScript contracts for IDs, Results, Errors, Lifecycle states, Logging, Configuration, and Permissions.',
    dependencies: [],
    exports: ['.'],
  },
  {
    name: '@valdevra/utilities',
    version: VWS_IDENTITY.version,
    domain: 'Shared Foundations',
    phase: 1,
    status: 'implemented',
    purpose: 'Tree-shakeable utilities: Identity, Prototype-safe Object ops, Array helpers, LIFO Resource disposal, Async primitives & RequestDeduplicator, Browser capability detection & Worker fallback, Validation, SemVer, Redacted Serialization, and Traversal-safe Paths.',
    dependencies: ['@valdevra/types'],
    exports: ['.', './identity', './object', './async', './validation', './version', './serialization', './path', './result', './array', './resource', './browser'],
  },
  {
    name: '@valdevra/core',
    version: VWS_IDENTITY.version,
    domain: 'Core Platform Services',
    phase: 1,
    status: 'implemented',
    purpose: 'StudioInstance creation, ServiceRegistry & scoped DI with cycle detection, 10-state LifecycleManager, ValdevraError hierarchy, and redacted StructuredLogger.',
    dependencies: ['@valdevra/types', '@valdevra/utilities'],
    exports: ['.', './errors', './logging', './lifecycle', './di', './studio'],
  },
  {
    name: '@valdevra/configuration',
    version: VWS_IDENTITY.version,
    domain: 'Configuration',
    phase: 1,
    status: 'implemented',
    purpose: 'Typed schema validation, environment overrides, schema migration, deep-frozen snapshots, and SecretReference redaction & provider resolution.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core'],
    exports: ['.', './schema', './secrets', './engine'],
  },
  {
    name: '@valdevra/security',
    version: VWS_IDENTITY.version,
    domain: 'Security & Governance',
    phase: 3,
    status: 'implemented',
    purpose: 'RBAC roles with inheritance, explicit allow/deny policy rules, project boundary isolation, and bounded security audit logging.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core'],
    exports: ['.'],
  },
  {
    name: '@valdevra/authentication',
    version: VWS_IDENTITY.version,
    domain: 'Security & Identity',
    phase: 3,
    status: 'implemented',
    purpose: 'AuthProvider credential contracts, 256-bit cryptographically random SessionManager tokens (rotation, bounded revocation, frozen principals), portable timingSafeEqual, Web Crypto PBKDF2-SHA256 hashSecretAsync/verifySecretAsync, and local defaultHashSecret helper.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security'],
    exports: ['.'],
  },
  {
    name: '@valdevra/events',
    version: VWS_IDENTITY.version,
    domain: 'Events & Extensibility',
    phase: 2,
    status: 'implemented',
    purpose: 'Typed EventBus with wildcard matching and error isolation, plus prioritized HookManager enforcing AuthorizationEngine and timeouts.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security'],
    exports: ['.'],
  },
  {
    name: '@valdevra/infrastructure',
    version: VWS_IDENTITY.version,
    domain: 'Infrastructure & Persistence',
    phase: 3,
    status: 'implemented',
    purpose: 'StorageAdapter, ProjectFilesystem traversal guards & isolated file watching, DatabaseAdapter (atomic-snapshot rollback contract), MigrationRunner, and Node FS driver (./node).',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security'],
    exports: ['.', './node'],
  },
  {
    name: '@valdevra/projects',
    version: VWS_IDENTITY.version,
    domain: 'Project & Extensibility Systems',
    phase: 2,
    status: 'implemented',
    purpose: 'ProjectManager lifecycle, CapabilityRegistry dependency graph, ModuleRegistry, isolated PluginHost, and declarative ExtensionRegistry.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/configuration', '@valdevra/security', '@valdevra/events', '@valdevra/infrastructure'],
    exports: ['.'],
  },
  {
    name: '@valdevra/frameworks',
    version: VWS_IDENTITY.version,
    domain: 'Framework Compatibility',
    phase: 4,
    status: 'partially_implemented',
    purpose: 'ReactVite, NextJs, and NodeJs adapters, npm SemVer/ESM analyzer, plus universal LanguageRegistry (12 honest adapters), PackageManagerRegistry (12 detectors), ToolchainRegistry, CodeIntelligenceProvider contracts, and TechnologyDetector (./languages); native ValdevraFrameworkAdapter remains blocked until Valdevra.js source is supplied.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/projects'],
    exports: ['.', './languages'],
  },
  {
    name: '@valdevra/generator',
    version: VWS_IDENTITY.version,
    domain: 'Code Generation & Blueprints',
    phase: 4,
    status: 'implemented',
    purpose: 'Safe template interpolation (if/else/unless), directories, dependencies, post-actions, conflict & dry-run planning, and 5 composable blueprints (api-service, saas-dashboard, blog-cms, ecommerce-store, business-site).',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security', '@valdevra/infrastructure', '@valdevra/projects', '@valdevra/frameworks'],
    exports: ['.'],
  },
  {
    name: '@valdevra/execution',
    version: VWS_IDENTITY.version,
    domain: 'Execution & Deployment',
    phase: 5,
    status: 'implemented',
    purpose: 'RuntimeManager with managed process lifecycle & pluggable RuntimeProvider, ExternalExecutionProvider & locality registry, SandboxManager, fail-closed EnvironmentManager, checksummed ArtifactRegistry, cancellable BuildEngine with diagnostics, and RBAC-gated DeploymentEngine with pluggable DeploymentProvider.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security', '@valdevra/infrastructure', '@valdevra/projects'],
    exports: ['.'],
  },
  {
    name: '@valdevra/api',
    version: VWS_IDENTITY.version,
    domain: 'API & Route Dispatch',
    phase: 5,
    status: 'implemented',
    purpose: 'Typed ApiRouter with path params, Bearer SessionManager resolution, fail-closed AuthorizationEngine guards, sliding-window rate limits, and status error mapping.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security', '@valdevra/authentication'],
    exports: ['.'],
  },
  {
    name: '@valdevra/ai',
    version: VWS_IDENTITY.version,
    domain: 'AI & Autonomous Agents',
    phase: 6,
    status: 'implemented',
    purpose: 'Provider-independent AiRegistry, ModelRouter, ContractTestAiProvider (local stub), Valdevra Core contracts, AgentRegistry (13 types, 9 lifecycle states), AgentSessionManager (5-scope working state), separate ScopedMemoryStore & versioned AgentArtifactStore (in-memory defaults), ContextManager & ContextCache, ToolBroker/ToolsetRegistry/ApprovalManager, PlanningEngine, AgentRuntime (5 multi-agent orchestrators), KnowledgeRetriever, Recorder/Replayer, Evaluator, Telemetry, and explicit contracts for remote A2A, browser, code-exec, and deployment providers.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/security', '@valdevra/projects'],
    exports: ['.', './agents', './sessions', './memory-artifacts', './context', './tools-extended', './planning', './runtime', './evaluation', './operations'],
  },
  {
    name: '@valdevra/workflows',
    version: VWS_IDENTITY.version,
    domain: 'Workflow Orchestration',
    phase: 6,
    status: 'implemented',
    purpose: 'Sequential, parallel, and conditional WorkflowEngine supporting retries, timeouts, cancellation tokens, idempotency keys, run history tracking, and checkpoints with list/delete.',
    dependencies: ['@valdevra/types', '@valdevra/utilities', '@valdevra/core', '@valdevra/events'],
    exports: ['.'],
  },
  {
    name: VWS_IDENTITY.packageName,
    version: VWS_IDENTITY.version,
    domain: 'Unified Public SDK',
    phase: 7,
    status: 'implemented',
    purpose: 'Unified VWS SDK facade (VWS_IDENTITY, createStudioWorkspace() / createVwsWorkspace(), AutonomousAppGenerator) and 23 export entries (root "." plus 22 tree-shakeable subpaths including ./languages, ./agents, ./orchestration, ./evaluation, and ./autonomous-generator) covering the entire 16-package Valdevra Web Studio SDK.',
    dependencies: [
      '@valdevra/types',
      '@valdevra/utilities',
      '@valdevra/core',
      '@valdevra/configuration',
      '@valdevra/security',
      '@valdevra/authentication',
      '@valdevra/events',
      '@valdevra/infrastructure',
      '@valdevra/projects',
      '@valdevra/frameworks',
      '@valdevra/generator',
      '@valdevra/execution',
      '@valdevra/api',
      '@valdevra/ai',
      '@valdevra/workflows',
    ],
    exports: [
      '.',
      './types',
      './utilities',
      './core',
      './configuration',
      './security',
      './authentication',
      './events',
      './infrastructure',
      './projects',
      './plugins',
      './extensions',
      './frameworks',
      './languages',
      './generator',
      './execution',
      './api',
      './ai',
      './agents',
      './orchestration',
      './evaluation',
      './autonomous-generator',
      './workflows',
    ],
  },
];

// Preserved alias for backwards imports
export const PHASE_1_PACKAGES = SDK_PACKAGES;

export const ROADMAP_PHASES: readonly PhaseRoadmapItem[] = [
  {
    phase: 0,
    title: 'Repository & Technical Discovery',
    scope: 'Workspace inspection, Valdevra.js availability check, ADRs, Risk Register, Dependency DAG',
    status: 'implemented',
    deliverables: 'Phase 0 Discovery Report, ADRs, Risk Register, Roadmap',
  },
  {
    phase: 1,
    title: 'SDK Foundation',
    scope: '@valdevra/types, @valdevra/utilities, @valdevra/core, @valdevra/configuration',
    status: 'implemented',
    deliverables: '4 ESM packages, strict TypeScript references, DI & lifecycle FSM',
  },
  {
    phase: 2,
    title: 'Project & Extensibility Systems',
    scope: 'ProjectManager, Capabilities, Modules, isolated Plugins, Extensions, EventBus, HookManager',
    status: 'implemented',
    deliverables: '@valdevra/events & @valdevra/projects with dependency/conflict resolution',
  },
  {
    phase: 3,
    title: 'Security & Infrastructure',
    scope: 'AuthorizationEngine RBAC, SessionManager & AuthProvider, StorageAdapter, ProjectFilesystem (with watch), Database & MigrationRunner',
    status: 'implemented',
    deliverables: '@valdevra/security, @valdevra/authentication & @valdevra/infrastructure with traversal, session & RBAC gates',
  },
  {
    phase: 4,
    title: 'Framework & Universal Language Support',
    scope: 'React/Next/Node adapters, universal LanguageRegistry (12 adapters), PackageManagerRegistry (12 detectors), TechnologyDetector, npm compatibility inspector, GeneratorEngine; Valdevra.js blocked',
    status: 'partially_implemented',
    deliverables: 'Ready adapters, universal language layer & Generator shipped; ValdevraFrameworkAdapter blocked on external source',
  },
  {
    phase: 5,
    title: 'Execution, Blueprints & Deployment',
    scope: 'BlueprintEngine, ApiRouter, RuntimeManager (process lifecycle), ExternalExecutionProvider registry, SandboxManager, BuildEngine, ArtifactRegistry, DeploymentEngine (async health & rollback)',
    status: 'implemented',
    deliverables: '5 composable blueprints, external execution contracts, @valdevra/api guards, checksummed artifacts & RBAC-gated deploy',
  },
  {
    phase: 6,
    title: 'AI & Valdevra Core Contracts + Workflows',
    scope: 'AiRegistry, ToolBroker, Valdevra Core contracts, parallel/retried WorkflowEngine',
    status: 'implemented',
    deliverables: '@valdevra/ai & @valdevra/workflows packages with workflow-scoped idempotency & checkpoints',
  },
  {
    phase: 7,
    title: 'Public SDK, Tests & Benchmarks',
    scope: '@valdevra/valdevra-web-studio-sdk facade, VWS_IDENTITY metadata, web-only Node builtin guard, compatibility matrix, migration guide, CI & release workflows, runnable examples, security/stability & E2E tests',
    status: 'implemented',
    deliverables: '16 buildable ESM packages (v0.5.0), automated unit/regression/E2E test suites, 4 examples & benchmark suite',
  },
  {
    phase: 8,
    title: 'Agent Core, State & Memory',
    scope: 'ModelRouter, AgentRegistry, AgentSessionManager (5-scope state + snapshots), ScopedMemoryStore, versioned AgentArtifactStore, ContextManager, extended ToolBroker/ToolsetRegistry/ApprovalManager',
    status: 'partially_implemented',
    deliverables: 'Zero-dependency runtime & stores in @valdevra/ai; default stores are in-memory and default AI provider is ContractTestAiProvider',
  },
  {
    phase: 9,
    title: 'Planning & Multi-Agent Orchestration',
    scope: 'PlanningEngine DAG & ReAct trace, AgentRuntime tool loops, plugins/callbacks, request/response processors, streaming, delegation, transfer, sequential/parallel/loop/dynamic/custom orchestration',
    status: 'implemented',
    deliverables: 'Deterministic orchestration with parallel conflict detection, anti-cycle routing, and pause/resume approval continuations',
  },
  {
    phase: 10,
    title: 'Knowledge, Replay, Evaluation & Interop',
    scope: 'InMemoryKnowledgeRetriever, AgentRecorder/AgentReplayer, AgentEvaluator, AgentTelemetryCollector, plus RemoteAgentProvider, BrowserInteractionProvider, CodeExecutionContract, and AgentDeploymentProvider',
    status: 'partially_implemented',
    deliverables: 'Local retrieval, redacted replay, scoring & telemetry implemented; remote A2A, browser, OS code-exec & deployment stay provider contracts',
  },
  {
    phase: 11,
    title: 'Autonomous Application Generator',
    scope: '30-stage AutonomousAppGenerator with 5 modes, 6 mandatory quality gates, checkpoints, change-impact indexing, approval gates, continueProject(), and honest DeliveryReport',
    status: 'partially_implemented',
    deliverables: 'Integrated with ProjectManager, BlueprintEngine, TechnologyDetector & BuildEngine; native installs, tests & deploys require host providers',
  },
  {
    phase: 12,
    title: 'Unified Facade & Workbench Expansion',
    scope: '23 facade export entries ("." + 22 subpaths), expanded ConfigCategory (13), PermissionScope (17), STANDARD_HOOK_POINTS (14 groups), Agents & Generator workbench tab, docs & examples',
    status: 'implemented',
    deliverables: './agents, ./orchestration, ./evaluation, ./autonomous-generator subpaths, example 04, and interactive browser workbench tab',
  },
];

export const ADR_RECORDS: readonly AdrEntry[] = [
  {
    id: 'ADR-001',
    title: 'ESM-First Monorepo with Strict Package DAG',
    status: 'Accepted',
    context: 'Large SDKs easily accumulate circular imports and heavy transitive bundles.',
    decision: 'Enforce a strict acyclic 16-package dependency DAG with sideEffects: false and subpath exports.',
    consequences: 'Every package compiles and tree-shakes independently via tsc -b project references.',
  },
  {
    id: 'ADR-002',
    title: 'Fail-Closed Security Boundaries Across Subsystems',
    status: 'Accepted',
    context: 'Hooks, filesystems, AI tools, and deployments cannot rely on caller self-discipline.',
    decision: 'Require AuthorizationEngine checks for hooks with permissions, ProjectFilesystem, ToolBroker, and production deployments.',
    consequences: 'Explicit AuthorizationError on missing principal or unauthorized scope, with full AuditEntry records.',
  },
  {
    id: 'ADR-003',
    title: 'Honest Blocker Contract for Unattached Valdevra.js',
    status: 'Accepted',
    context: 'No Valdevra.js framework repository or API specification exists in this workspace.',
    decision: 'Expose ValdevraFrameworkAdapter with availability="blocked" and throw ValdevraFrameworkUnavailableError on scaffold/build calls.',
    consequences: 'Zero invented framework APIs; ready to integrate as soon as real Valdevra.js contracts are connected.',
  },
  {
    id: 'ADR-004',
    title: 'Provider-Agnostic Valdevra Core Contracts',
    status: 'Accepted',
    context: 'Valdevra Web Studio SDK (VWS) must remain decoupled from external LLM SDKs and remote Valdevra Core services while still letting hosts plug in real providers.',
    decision: 'Keep ProjectIntelligenceProvider, ContextRetriever, MemoryStore, AgentDefinition, and ToolBroker interfaces in @valdevra/ai with zero third-party SDK dependencies.',
    consequences: 'Hosts can swap in external Valdevra Core or live model adapters without changing agent definitions or application code.',
  },
  {
    id: 'ADR-005',
    title: 'Web-Only SDK Runtime vs. Universal Managed Project Targets',
    status: 'Accepted',
    context: 'Valdevra Web Studio runs directly in modern web browsers, while users author projects targeting TypeScript, Python, Go, Rust, Java, C#, PHP, Ruby, and SQL.',
    decision: 'Keep all 16 SDK packages free of Node builtin imports (except the explicitly isolated @valdevra/infrastructure/node adapter, verified in CI) and model multi-language inspection via @valdevra/frameworks/languages, delegating native builds and installs to ExternalExecutionProvider.',
    consequences: 'The SDK stays portable across browser runtimes with honest capability disclosures and zero false claims of in-browser native compilation.',
  },
  {
    id: 'ADR-006',
    title: 'Native Zero-Dependency Agent Runtime & Autonomous Generator in Existing DAG',
    status: 'Accepted',
    context: 'Adding autonomous agent engineering and 30-stage application generation could bloat the package count or break lockstep publishing.',
    decision: 'Place the native agent runtime, sessions, memory, planning, evaluation, and interop contracts inside @valdevra/ai (10 exports) and the 30-stage AutonomousAppGenerator inside @valdevra/valdevra-web-studio-sdk (23 exports), reusing ProjectManager, BlueprintEngine, TechnologyDetector, and BuildEngine.',
    consequences: 'Preserves the exact 16-package acyclic DAG, tree-shakeable subpaths, and honest boundaries between local SDK execution and external host providers.',
  },
];

export const RISK_REGISTER: readonly RiskEntry[] = [
  {
    id: 'RSK-01',
    risk: 'Valdevra.js source repository is absent from workspace',
    severity: 'High',
    mitigation: 'Enforced ValdevraFrameworkUnavailableError & blocked policy in @valdevra/frameworks.',
    owner: 'Framework Architecture',
  },
  {
    id: 'RSK-02',
    risk: 'In-process sandbox / checkpoint durability misinterpretation',
    severity: 'Medium',
    mitigation: 'Explicit osLevelIsolation=false & isDurableAcrossRestarts=false flags on contracts.',
    owner: 'Execution & Workflows',
  },
  {
    id: 'RSK-03',
    risk: 'Secret leakage through logs, configs, or environment dumps',
    severity: 'High',
    mitigation: 'Automatic masking in StructuredLogger, ConfigurationEngine.serializeSafe(), and EnvironmentManager.exportSafe().',
    owner: 'Security Engineering',
  },
  {
    id: 'RSK-04',
    risk: 'Path traversal or unauthorized production deploys',
    severity: 'High',
    mitigation: 'resolveSafeRelativePath containment in ProjectFilesystem/NodeStorageAdapter and deployment:deploy RBAC gate.',
    owner: 'Infrastructure & Execution',
  },
  {
    id: 'RSK-05',
    risk: 'Non-durable in-memory agent stores and stubbed default AI provider',
    severity: 'Medium',
    mitigation: 'Explicit isDurableAcrossRestarts=false flags, isTestStub=true on ContractTestAiProvider, and DeliveryReport honesty disclosures separating defaults from provider-backed steps.',
    owner: 'AI & Agent Runtime',
  },
];

export const STATUS_LABEL: Readonly<Record<ImplementationStatus, string>> = {
  implemented: 'Implemented',
  partially_implemented: 'Partial / Defaults',
  experimental: 'Experimental',
  planned: 'Planned',
  blocked: 'Blocked',
  unsupported: 'Unsupported',
};
