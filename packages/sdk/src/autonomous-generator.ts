import { OperationalError, ValidationError, normalizeError } from '@valdevra/core';
import {
  createId,
  createTimestamp,
  deepClone,
  measureExecution,
  safeJsonParse,
  type CancellationToken,
} from '@valdevra/utilities';
import type { AuthorizationEngine, SecurityPrincipal } from '@valdevra/security';
import { STANDARD_HOOK_POINTS, type EventBus, type HookManager } from '@valdevra/events';
import type { CapabilityRegistry, ProjectManager, ProjectRecord } from '@valdevra/projects';
import {
  ValdevraFrameworkUnavailableError,
  type FrameworkRegistry,
  type TechnologyDetector,
  type TechnologyProfile,
} from '@valdevra/frameworks';
import type { BlueprintEngine, GeneratorEngine } from '@valdevra/generator';
import type { BuildEngine, BuildReport } from '@valdevra/execution';
import {
  ApprovalManager,
  DefaultProjectIntelligenceProvider,
  InMemoryKnowledgeRetriever,
  PlanningEngine,
  type AgentDefinition,
  type AgentRuntime,
  type ApprovalRequest,
  type CodeReviewReport,
  type ExecutionPlan,
  type ProjectSummaryIndex,
  type ScopedMemoryStore,
  type TestResultSummary,
} from '@valdevra/ai';

export type AutonomousGeneratorMode =
  | 'autonomous'
  | 'supervised'
  | 'interactive'
  | 'targeted'
  | 'existing_project';

export type GeneratorStageGroup =
  | 'discovery'
  | 'architecture'
  | 'contracts'
  | 'implementation'
  | 'verification'
  | 'delivery';

export type QualityGateId =
  | 'requirements'
  | 'architecture'
  | 'data-contracts'
  | 'build'
  | 'tests'
  | 'security';

export interface GeneratorStageDefinition {
  readonly index: number;
  readonly id: string;
  readonly title: string;
  readonly group: GeneratorStageGroup;
  readonly description: string;
  readonly gate?: QualityGateId;
  readonly defaultSupervisedCheckpoint?: boolean;
  readonly runsInTargeted?: boolean;
  readonly runsInExisting?: boolean;
}

export const AUTONOMOUS_GENERATOR_STAGES: readonly GeneratorStageDefinition[] = Object.freeze([
  { index: 1, id: '01-idea-intake', title: 'Idea Intake & Normalization', group: 'discovery', description: 'Capture and validate the user prompt, project title, and requested goals.', runsInTargeted: true, runsInExisting: true },
  { index: 2, id: '02-requirements-analysis', title: 'Requirements & Feature Analysis', group: 'discovery', description: 'Derive structured functional requirements, entities, and acceptance criteria.', gate: 'requirements', runsInTargeted: true, runsInExisting: true },
  { index: 3, id: '03-domain-modeling', title: 'Domain & Entity Modeling', group: 'discovery', description: 'Identify core domain entities, fields, and module boundaries.', runsInExisting: true },
  { index: 4, id: '04-scope-and-constraints', title: 'Scope, Constraints & Risks', group: 'discovery', description: 'Record explicit non-goals, runtime constraints, and known blockers.', runsInExisting: true },
  { index: 5, id: '05-execution-plan', title: 'Execution Plan Decomposition', group: 'discovery', description: 'Build a validated DAG execution plan with PlanningEngine.', defaultSupervisedCheckpoint: true, runsInTargeted: true, runsInExisting: true },
  { index: 6, id: '06-team-formation', title: 'Autonomous Team Formation', group: 'architecture', description: 'Assemble a right-sized set of specialist agent roles matched to complexity.', runsInExisting: true },
  { index: 7, id: '07-technology-selection', title: 'Technology & Blueprint Selection', group: 'architecture', description: 'Select target framework and blueprint while honoring blocked adapters honestly.', runsInExisting: true },
  { index: 8, id: '08-system-architecture', title: 'System Architecture Specification', group: 'architecture', description: 'Define layered module architecture, state boundaries, and integration contracts.', gate: 'architecture', defaultSupervisedCheckpoint: true, runsInExisting: true },
  { index: 9, id: '09-project-workspace', title: 'Project Workspace Provisioning', group: 'architecture', description: 'Create a new project or load and verify an existing project workspace.', runsInTargeted: true, runsInExisting: true },
  { index: 10, id: '10-repository-indexing', title: 'Repository Indexing & Detection', group: 'architecture', description: 'Run TechnologyDetector, metadata intelligence, symbol indexing, and knowledge ingestion.', runsInTargeted: true, runsInExisting: true },
  { index: 11, id: '11-data-schema', title: 'Data Schema & Validation Contracts', group: 'contracts', description: 'Define structured entity types and runtime validation rules.', gate: 'data-contracts' },
  { index: 12, id: '12-api-contracts', title: 'API & Service Contracts', group: 'contracts', description: 'Specify typed endpoints, operations, and response envelopes.' },
  { index: 13, id: '13-auth-and-rbac', title: 'Authentication & Authorization Plan', group: 'contracts', description: 'Map roles, least-privilege permissions, and protected operations.' },
  { index: 14, id: '14-config-and-env', title: 'Configuration & Environment Template', group: 'contracts', description: 'Generate secret-free configuration contract and .env.example.' },
  { index: 15, id: '15-scaffold-blueprint', title: 'Blueprint & Template Scaffolding', group: 'implementation', description: 'Apply the selected BlueprintEngine scaffold into the project filesystem.' },
  { index: 16, id: '16-core-domain-code', title: 'Core Domain & State Modules', group: 'implementation', description: 'Write clean, editable domain types and entity factory modules.' },
  { index: 17, id: '17-backend-services', title: 'Backend & API Route Modules', group: 'implementation', description: 'Write typed API contract and handler modules.' },
  { index: 18, id: '18-frontend-shell', title: 'Frontend UI Shell & Entrypoint', group: 'implementation', description: 'Write or verify clean frontend shell entry files.' },
  { index: 19, id: '19-feature-workflows', title: 'Feature Workflows & Targeted Edits', group: 'implementation', description: 'Implement requested feature registry or targeted incremental updates.', runsInTargeted: true, runsInExisting: true },
  { index: 20, id: '20-package-manifest', title: 'Dependency & TypeScript Manifests', group: 'implementation', description: 'Generate package.json and tsconfig.json without running in-browser installs.' },
  { index: 21, id: '21-change-impact', title: 'Change-Impact & Import Analysis', group: 'implementation', description: 'Inspect relative import edges and compute blast radius of edited files.', defaultSupervisedCheckpoint: true, runsInTargeted: true, runsInExisting: true },
  { index: 22, id: '22-static-checks', title: 'Static Structure & Import Checks', group: 'verification', description: 'Validate JSON manifests, file contents, and relative import targets.', runsInTargeted: true, runsInExisting: true },
  { index: 23, id: '23-build-verification', title: 'Build Pipeline Verification', group: 'verification', description: 'Execute BuildEngine.buildProject and publish a verifiable build artifact.', gate: 'build', runsInTargeted: true, runsInExisting: true },
  { index: 24, id: '24-test-generation', title: 'Test Scaffold Synthesis', group: 'verification', description: 'Generate deterministic verification checks for the created domain module.' },
  { index: 25, id: '25-test-execution', title: 'Test Suite Execution', group: 'verification', description: 'Run injected test runner provider or record honest external-execution requirement.', gate: 'tests', runsInTargeted: true, runsInExisting: true },
  { index: 26, id: '26-security-and-review', title: 'Security Scan & Code Review', group: 'verification', description: 'Scan for unsafe patterns/secrets and run optional review/security providers.', gate: 'security', defaultSupervisedCheckpoint: true, runsInTargeted: true, runsInExisting: true },
  { index: 27, id: '27-docs-and-readme', title: 'README & Handover Documentation', group: 'delivery', description: 'Write an accurate README.md summarizing structure and next external steps.' },
  { index: 28, id: '28-deployment-readiness', title: 'Deployment Readiness Check', group: 'delivery', description: 'Verify deployment target metadata and gate production actions on approval.' },
  { index: 29, id: '29-delivery-report', title: 'Honest Delivery Report', group: 'delivery', description: 'Compile implemented, partially implemented, and unimplemented capabilities.', runsInTargeted: true, runsInExisting: true },
  { index: 30, id: '30-handover-checkpoint', title: 'Final Checkpoint & Handover', group: 'delivery', description: 'Persist final checkpoint state and optional project memory record.', runsInTargeted: true, runsInExisting: true },
]);

export type StageExecutionStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'blocked'
  | 'waiting_approval';

export type StageBackingKind =
  | 'deterministic_sdk'
  | 'deterministic_default'
  | 'provider_backed'
  | 'custom_handler'
  | 'skipped';

export interface StageExecutionRecord {
  readonly index: number;
  readonly id: string;
  readonly title: string;
  readonly group: GeneratorStageGroup;
  readonly status: StageExecutionStatus;
  readonly backing: StageBackingKind;
  readonly summary: string;
  readonly durationMs: number;
  readonly filesTouched: readonly string[];
  readonly warnings: readonly string[];
  readonly error?: string;
  readonly completedAt?: string;
}

export type QualityGateStatus = 'pending' | 'passed' | 'passed_with_warnings' | 'failed';

export interface QualityGateReport {
  readonly id: QualityGateId;
  readonly stageId: string;
  readonly status: QualityGateStatus;
  readonly summary: string;
  readonly issues: readonly string[];
  readonly requiresExternalExecution: boolean;
}

export interface ProjectFileSymbolInfo {
  readonly path: string;
  readonly exports: readonly string[];
  readonly relativeImports: readonly string[];
  readonly byteLength: number;
}

export interface ChangeImpactReport {
  readonly projectId: string;
  readonly changedPaths: readonly string[];
  readonly directlyAffected: readonly string[];
  readonly transitivelyAffected: readonly string[];
  readonly totalIndexedFiles: number;
}

export interface SecurityFinding {
  readonly filePath: string;
  readonly severity: 'low' | 'medium' | 'high';
  readonly rule: string;
  readonly message: string;
}

export interface DeliveryReportItem {
  readonly stageId: string;
  readonly title: string;
  readonly reason: string;
}

export interface DeliveryReport {
  readonly projectId: string;
  readonly projectName: string;
  readonly mode: AutonomousGeneratorMode;
  readonly framework: string;
  readonly blueprintId?: string;
  readonly generatedAt: string;
  readonly implemented: readonly DeliveryReportItem[];
  readonly partiallyImplemented: readonly DeliveryReportItem[];
  readonly unimplemented: readonly DeliveryReportItem[];
  readonly filesCreatedOrUpdated: readonly string[];
  readonly qualityGates: readonly QualityGateReport[];
  readonly requiresExternalExecution: readonly string[];
  readonly warnings: readonly string[];
  readonly honestyNotice: string;
}

export interface GeneratorCheckpoint {
  readonly id: string;
  readonly afterStageIndex: number;
  readonly afterStageId: string;
  readonly createdAt: string;
  readonly reason: string;
}

export interface GeneratorTeamMember {
  readonly agentId: string;
  readonly name: string;
  readonly role: string;
  readonly responsibility: string;
}

export interface GeneratorProviders {
  readonly testRunner?: (input: {
    readonly projectId: string;
    readonly files: readonly string[];
  }) => Promise<TestResultSummary> | TestResultSummary;
  readonly codeReviewer?: (input: {
    readonly projectId: string;
    readonly files: Readonly<Record<string, string>>;
  }) => Promise<CodeReviewReport> | CodeReviewReport;
  readonly securityScanner?: (input: {
    readonly projectId: string;
    readonly files: Readonly<Record<string, string>>;
  }) => Promise<readonly SecurityFinding[]> | readonly SecurityFinding[];
  readonly stageHandlers?: Readonly<
    Record<
      string,
      (context: {
        readonly runId: string;
        readonly projectId?: string;
        readonly request: AutonomousGeneratorRequest;
        readonly writeFile: (path: string, content: string) => Promise<void>;
        readonly readFile: (path: string) => Promise<string | undefined>;
        readonly listFiles: () => Promise<readonly string[]>;
      }) => Promise<{ readonly summary: string; readonly warnings?: readonly string[]; readonly backing?: StageBackingKind }> | { readonly summary: string; readonly warnings?: readonly string[]; readonly backing?: StageBackingKind }
    >
  >;
}

export interface AutonomousGeneratorRequest {
  readonly projectName: string;
  readonly idea: string;
  readonly mode?: AutonomousGeneratorMode;
  readonly projectId?: string;
  readonly blueprintId?: string;
  readonly framework?: string;
  readonly features?: readonly string[];
  readonly targetEnvironment?: 'development' | 'preview' | 'staging' | 'production';
  readonly principal: SecurityPrincipal;
  readonly supervisedCheckpoints?: readonly string[];
  readonly approvalCategories?: readonly ApprovalRequest['category'][];
  readonly destructiveChanges?: readonly { readonly path: string; readonly reason: string }[];
  readonly requireExternalTestExecution?: boolean;
  readonly providers?: GeneratorProviders;
  readonly token?: CancellationToken;
  readonly onStageUpdate?: (record: StageExecutionRecord) => void;
}

export type AutonomousGeneratorRunStatus =
  | 'running'
  | 'paused'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface AutonomousGeneratorRun {
  readonly runId: string;
  readonly mode: AutonomousGeneratorMode;
  readonly status: AutonomousGeneratorRunStatus;
  readonly projectId?: string;
  readonly projectName: string;
  readonly framework?: string;
  readonly blueprintId?: string;
  readonly complexity: 'small' | 'medium' | 'large';
  readonly currentStageIndex: number;
  readonly totalStages: number;
  readonly stages: readonly StageExecutionRecord[];
  readonly qualityGates: readonly QualityGateReport[];
  readonly team: readonly GeneratorTeamMember[];
  readonly plan?: ExecutionPlan;
  readonly technologyProfile?: TechnologyProfile;
  readonly projectSummary?: ProjectSummaryIndex;
  readonly symbolIndex: readonly ProjectFileSymbolInfo[];
  readonly impactReport?: ChangeImpactReport;
  readonly buildReport?: BuildReport;
  readonly testSummary?: TestResultSummary;
  readonly securityFindings: readonly SecurityFinding[];
  readonly filesTouched: readonly string[];
  readonly checkpoints: readonly GeneratorCheckpoint[];
  readonly pendingApproval?: ApprovalRequest;
  readonly pausedReason?: string;
  readonly feedbackHistory: readonly string[];
  readonly deliveryReport?: DeliveryReport;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

interface InternalRunState {
  readonly runId: string;
  readonly request: AutonomousGeneratorRequest;
  readonly mode: AutonomousGeneratorMode;
  status: AutonomousGeneratorRunStatus;
  projectId: string | undefined;
  projectName: string;
  normalizedIdea: string;
  requirements: string[];
  entities: string[];
  framework: string | undefined;
  blueprintId: string | undefined;
  complexity: 'small' | 'medium' | 'large';
  nextStageCursor: number;
  readonly stages: StageExecutionRecord[];
  readonly gates: Map<QualityGateId, QualityGateReport>;
  team: GeneratorTeamMember[];
  plan: ExecutionPlan | undefined;
  technologyProfile: TechnologyProfile | undefined;
  projectSummary: ProjectSummaryIndex | undefined;
  symbolIndex: ProjectFileSymbolInfo[];
  impactReport: ChangeImpactReport | undefined;
  buildReport: BuildReport | undefined;
  testSummary: TestResultSummary | undefined;
  securityFindings: SecurityFinding[];
  readonly filesTouched: Set<string>;
  readonly checkpoints: GeneratorCheckpoint[];
  pendingApproval: ApprovalRequest | undefined;
  pausedReason: string | undefined;
  readonly feedbackHistory: string[];
  deliveryReport: DeliveryReport | undefined;
  errorCode: string | undefined;
  errorMessage: string | undefined;
  skipRemainingPauses: boolean;
  readonly approvedCategoriesThisRun: Set<string>;
  readonly startedAt: string;
  updatedAt: string;
}

const SECRET_SCAN_PATTERNS: readonly { readonly rule: string; readonly regex: RegExp; readonly severity: SecurityFinding['severity']; readonly message: string }[] = [
  { rule: 'hardcoded-private-key', regex: /BEGIN\s+(?:RSA|EC|OPENSSH|PRIVATE)\s+KEY/, severity: 'high', message: 'Potential hardcoded private key material detected.' },
  { rule: 'hardcoded-api-key', regex: /\b(?:sk_live_|sk_test_|AIza[0-9A-Za-z_-]{16,}|ghp_[0-9A-Za-z]{20,})/, severity: 'high', message: 'Potential hardcoded API token detected.' },
  { rule: 'hardcoded-password-literal', regex: /\b(?:password|passwd|apiSecret)\s*[:=]\s*['"][^'"$]{6,}['"]/i, severity: 'high', message: 'Potential hardcoded password or secret literal detected.' },
  { rule: 'dynamic-eval', regex: /\beval\s*\(/, severity: 'high', message: 'Unsafe dynamic eval() call detected.' },
  { rule: 'raw-inner-html', regex: /\.innerHTML\s*=/, severity: 'medium', message: 'Direct innerHTML assignment detected; prefer safe framework rendering.' },
];

function toSingleLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function slugifyName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'vws-app';
}

function toPascalCase(word: string): string {
  return word
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join('');
}

function inferBlueprintId(idea: string, requestedFramework?: string): string {
  const lower = idea.toLowerCase();
  if (requestedFramework === 'nodejs') return 'api-service';
  if (lower.includes('store') || lower.includes('shop') || lower.includes('commerce') || lower.includes('cart')) {
    return 'ecommerce-store';
  }
  if (lower.includes('blog') || lower.includes('cms') || lower.includes('article') || lower.includes('editorial')) {
    return 'blog-cms';
  }
  if (lower.includes('landing') || lower.includes('marketing') || lower.includes('company site') || lower.includes('brochure')) {
    return 'business-site';
  }
  if (lower.includes('api only') || lower.includes('rest api') || lower.includes('microservice') || lower.includes('backend service')) {
    return 'api-service';
  }
  return 'saas-dashboard';
}

function inferComplexity(idea: string, features: readonly string[]): 'small' | 'medium' | 'large' {
  const score = features.length * 2 + Math.floor(idea.trim().split(/\s+/).length / 10);
  if (score >= 7 || /multi-tenant|enterprise|erp|billing|marketplace|realtime/i.test(idea)) return 'large';
  if (score >= 3 || /dashboard|auth|crm|cms|store|ledger|workflow/i.test(idea)) return 'medium';
  return 'small';
}

function inferEntities(projectName: string, idea: string, features: readonly string[]): string[] {
  const text = `${projectName} ${idea} ${features.join(' ')}`.toLowerCase();
  const candidates: Array<[RegExp, string]> = [
    [/invoice|billing|ledger|payment|account/, 'Invoice'],
    [/customer|client|contact|crm/, 'Customer'],
    [/product|catalog|item|inventory|sku|store/, 'Product'],
    [/order|cart|checkout/, 'Order'],
    [/post|article|blog|page|content/, 'Post'],
    [/task|ticket|issue|project|board/, 'Task'],
    [/user|member|team|role|auth/, 'Member'],
    [/booking|appointment|reservation|event/, 'Booking'],
    [/metric|report|analytics|dashboard/, 'Report'],
  ];
  const found: string[] = [];
  for (const [re, entity] of candidates) {
    if (re.test(text) && !found.includes(entity)) {
      found.push(entity);
    }
  }
  if (found.length === 0) {
    const rawBase = toPascalCase(projectName).replace(/[^a-zA-Z0-9]/g, '') || 'Primary';
    const safeBase = /^[0-9]/.test(rawBase) ? `App${rawBase}` : rawBase;
    found.push(`${safeBase}Record`);
  }
  return found.slice(0, 6);
}

function normalizeRelativeImport(fromFile: string, specifier: string): string {
  const dirParts = fromFile.split('/').slice(0, -1);
  const specParts = specifier.split('/');
  const combined = [...dirParts];
  for (const seg of specParts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') combined.pop();
    else combined.push(seg);
  }
  return combined.join('/');
}

function indexProjectFiles(snapshot: Readonly<Record<string, string>>): ProjectFileSymbolInfo[] {
  const exportRe = /^\s*export\s+(?:async\s+)?(?:function|class|const|let|interface|type|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
  const importRe = /^\s*(?:import|export)\s+[^;'"]*?\sfrom\s+['"](\.[^'"]+)['"]/gm;
  const encoder = new TextEncoder();

  return Object.keys(snapshot)
    .sort()
    .map((filePath) => {
      const content = snapshot[filePath] ?? '';
      const exportsList = [...content.matchAll(exportRe)]
        .map((m) => m[1]!)
        .filter(Boolean);
      const importsList = [...content.matchAll(importRe)]
        .map((m) => normalizeRelativeImport(filePath, m[1]!))
        .filter(Boolean);
      return {
        path: filePath,
        exports: [...new Set(exportsList)],
        relativeImports: [...new Set(importsList)],
        byteLength: encoder.encode(content).byteLength,
      };
    });
}

function computeImpact(
  projectId: string,
  index: readonly ProjectFileSymbolInfo[],
  changedPaths: readonly string[],
): ChangeImpactReport {
  const changed = new Set(changedPaths);
  const reverseDeps = new Map<string, Set<string>>();
  for (const entry of index) {
    for (const imp of entry.relativeImports) {
      const candidates = [imp, `${imp}.ts`, `${imp}.tsx`, `${imp}.js`, imp.replace(/\.js$/, '.ts')];
      for (const cand of candidates) {
        let set = reverseDeps.get(cand);
        if (!set) {
          set = new Set();
          reverseDeps.set(cand, set);
        }
        set.add(entry.path);
      }
    }
  }

  const direct = new Set<string>();
  const transitive = new Set<string>();
  const queue: string[] = [];
  for (const path of changed) {
    for (const dep of reverseDeps.get(path) ?? []) {
      if (!changed.has(dep)) {
        direct.add(dep);
        queue.push(dep);
      }
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const dep of reverseDeps.get(cur) ?? []) {
      if (!changed.has(dep) && !direct.has(dep) && !transitive.has(dep)) {
        transitive.add(dep);
        queue.push(dep);
      }
    }
  }

  return {
    projectId,
    changedPaths: [...changed].sort(),
    directlyAffected: [...direct].sort(),
    transitivelyAffected: [...transitive].sort(),
    totalIndexedFiles: index.length,
  };
}

function buildTeamForComplexity(complexity: 'small' | 'medium' | 'large'): GeneratorTeamMember[] {
  const team: GeneratorTeamMember[] = [
    { agentId: 'vws-architect', name: 'Architect', role: 'architect', responsibility: 'Requirements, domain modeling, and architecture boundaries.' },
    { agentId: 'vws-builder', name: 'Builder', role: 'coder', responsibility: 'Blueprint scaffolding, domain code, and targeted feature edits.' },
    { agentId: 'vws-verifier', name: 'Verifier', role: 'verifier', responsibility: 'Static checks, build verification, and honest delivery report.' },
  ];
  if (complexity === 'medium' || complexity === 'large') {
    team.push({
      agentId: 'vws-reviewer',
      name: 'Reviewer',
      role: 'reviewer',
      responsibility: 'Security pattern scanning and code review quality gate.',
    });
  }
  if (complexity === 'large') {
    team.push({
      agentId: 'vws-planner',
      name: 'Planner',
      role: 'planner',
      responsibility: 'Multi-module DAG sequencing and change-impact analysis.',
    });
  }
  return team;
}

export interface AutonomousAppGeneratorDeps {
  readonly projects: ProjectManager;
  readonly capabilities: CapabilityRegistry;
  readonly generator: GeneratorEngine;
  readonly blueprints: BlueprintEngine;
  readonly frameworks: FrameworkRegistry;
  readonly technology: TechnologyDetector;
  readonly build: BuildEngine;
  readonly authorization: AuthorizationEngine;
  readonly planner?: PlanningEngine;
  readonly approvals?: ApprovalManager;
  readonly knowledge?: InMemoryKnowledgeRetriever;
  readonly agentRuntime?: AgentRuntime;
  readonly memory?: ScopedMemoryStore;
  readonly events?: EventBus;
  readonly hooks?: HookManager;
}

/**
 * 30-stage Autonomous AI Application Generator with 5 operating modes,
 * mandatory quality gates, checkpoint pause/resume, approval gating,
 * real ProjectManager/BlueprintEngine/BuildEngine integration, and honest delivery reporting.
 */
export class AutonomousAppGenerator {
  public readonly isDurableAcrossRestarts = false;
  private readonly deps: AutonomousAppGeneratorDeps;
  private readonly planner: PlanningEngine;
  private readonly approvals: ApprovalManager;
  private readonly knowledge: InMemoryKnowledgeRetriever;
  private readonly intelligence = new DefaultProjectIntelligenceProvider();
  private readonly runs = new Map<string, InternalRunState>();
  private readonly maxRuns = 200;

  constructor(deps: AutonomousAppGeneratorDeps) {
    this.deps = deps;
    this.planner = deps.planner ?? new PlanningEngine();
    this.approvals = deps.approvals ?? new ApprovalManager();
    this.knowledge = deps.knowledge ?? new InMemoryKnowledgeRetriever();
  }

  public getStageCatalog(): readonly GeneratorStageDefinition[] {
    return AUTONOMOUS_GENERATOR_STAGES;
  }

  public getRun(runId: string): AutonomousGeneratorRun | undefined {
    const state = this.runs.get(runId);
    return state ? this.toPublic(state) : undefined;
  }

  public listRuns(projectId?: string): readonly AutonomousGeneratorRun[] {
    return [...this.runs.values()]
      .filter((r) => !projectId || r.projectId === projectId)
      .map((r) => this.toPublic(r));
  }

  public async analyzeProjectImpact(
    projectId: string,
    changedPaths: readonly string[],
    principal?: SecurityPrincipal,
  ): Promise<ChangeImpactReport> {
    const fs = this.deps.projects.getFilesystem(projectId);
    const snapshot = await fs.snapshotFiles(principal ? { principal } : {});
    const index = indexProjectFiles(snapshot);
    return computeImpact(projectId, index, changedPaths);
  }

  public async start(request: AutonomousGeneratorRequest): Promise<AutonomousGeneratorRun> {
    this.deps.authorization.authorizeOrThrow({
      principal: request.principal,
      scope: 'generator',
      action: 'execute',
      ...(request.projectId ? { projectId: request.projectId } : {}),
    });

    const mode: AutonomousGeneratorMode = request.mode ?? 'autonomous';
    if (!request.projectName.trim()) {
      throw new ValidationError('Project name must be non-empty.', {
        code: 'GENERATOR_PROJECT_NAME_EMPTY',
      });
    }
    if (!request.idea.trim()) {
      throw new ValidationError('Application idea / objective must be non-empty.', {
        code: 'GENERATOR_IDEA_EMPTY',
      });
    }
    if ((mode === 'existing_project' || mode === 'targeted') && !request.projectId) {
      throw new ValidationError(`Mode "${mode}" requires an existing projectId.`, {
        code: 'GENERATOR_PROJECT_ID_REQUIRED',
      });
    }

    const now = createTimestamp();
    const runId = createId('gen');
    const state: InternalRunState = {
      runId,
      request,
      mode,
      status: 'running',
      projectId: request.projectId,
      projectName: request.projectName.trim(),
      normalizedIdea: request.idea.trim(),
      requirements: [],
      entities: [],
      framework: request.framework,
      blueprintId: request.blueprintId,
      complexity: inferComplexity(request.idea, request.features ?? []),
      nextStageCursor: 0,
      stages: AUTONOMOUS_GENERATOR_STAGES.map((def) => ({
        index: def.index,
        id: def.id,
        title: def.title,
        group: def.group,
        status: 'pending',
        backing: 'deterministic_sdk',
        summary: 'Pending',
        durationMs: 0,
        filesTouched: [],
        warnings: [],
      })),
      gates: new Map<QualityGateId, QualityGateReport>(
        AUTONOMOUS_GENERATOR_STAGES.filter((s) => s.gate !== undefined).map((s) => [
          s.gate!,
          {
            id: s.gate!,
            stageId: s.id,
            status: 'pending',
            summary: 'Not evaluated yet.',
            issues: [],
            requiresExternalExecution: false,
          },
        ]),
      ),
      team: [],
      plan: undefined,
      technologyProfile: undefined,
      projectSummary: undefined,
      symbolIndex: [],
      impactReport: undefined,
      buildReport: undefined,
      testSummary: undefined,
      securityFindings: [],
      filesTouched: new Set(),
      checkpoints: [],
      pendingApproval: undefined,
      pausedReason: undefined,
      feedbackHistory: [],
      deliveryReport: undefined,
      errorCode: undefined,
      errorMessage: undefined,
      skipRemainingPauses: false,
      approvedCategoriesThisRun: new Set(),
      startedAt: now,
      updatedAt: now,
    };
    this.runs.set(runId, state);
    while (this.runs.size > this.maxRuns) {
      let evictKey: string | undefined;
      for (const [id, entry] of this.runs) {
        if (entry.status === 'completed' || entry.status === 'failed' || entry.status === 'cancelled') {
          evictKey = id;
          break;
        }
      }
      if (!evictKey) {
        const oldest = this.runs.keys().next();
        if (oldest.done || oldest.value === runId) break;
        evictKey = oldest.value;
      }
      this.runs.delete(evictKey);
    }

    try {
      await this.deps.hooks?.execute(
        STANDARD_HOOK_POINTS.GENERATOR.BEFORE_RUN,
        { runId, mode, projectName: state.projectName },
        { principal: request.principal, ...(state.projectId ? { projectId: state.projectId } : {}) },
      );

      await this.drive(state, request.token);
    } catch (error) {
      if (state.status === 'running') {
        const normalized = normalizeError(error, 'GENERATOR_HOOK_FAILED');
        state.status = 'failed';
        state.errorCode = normalized.code;
        state.errorMessage = normalized.message;
        state.updatedAt = createTimestamp();
      }
      throw error;
    }
    return this.toPublic(state);
  }

  public async continueProject(input: {
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly features?: readonly string[];
    readonly mode?: 'targeted' | 'existing_project';
    readonly providers?: GeneratorProviders;
    readonly token?: CancellationToken;
  }): Promise<AutonomousGeneratorRun> {
    const project = this.deps.projects.get(input.projectId, { principal: input.principal });
    if (!project) {
      throw new OperationalError(`Project "${input.projectId}" does not exist.`, {
        code: 'PROJECT_NOT_FOUND',
      });
    }
    return this.start({
      projectId: project.id,
      projectName: project.name,
      framework: project.framework,
      idea: input.objective,
      mode: input.mode ?? 'targeted',
      principal: input.principal,
      ...(input.features ? { features: input.features } : {}),
      ...(input.providers ? { providers: input.providers } : {}),
      ...(input.token ? { token: input.token } : {}),
    });
  }

  public async resume(
    runId: string,
    options: {
      readonly feedback?: string;
      readonly skipRemainingPauses?: boolean;
      readonly token?: CancellationToken;
    } = {},
  ): Promise<AutonomousGeneratorRun> {
    const state = this.requireRun(runId);
    if (state.status !== 'paused' && state.status !== 'waiting_approval') {
      throw new OperationalError(
        `Generator run "${runId}" is "${state.status}" and cannot be resumed.`,
        { code: 'GENERATOR_NOT_PAUSED' },
      );
    }
    if (state.status === 'waiting_approval' && state.pendingApproval) {
      const approval = this.approvals.get(state.pendingApproval.id);
      if (!approval || approval.status === 'pending') {
        throw new OperationalError(
          `Approval "${state.pendingApproval.id}" is still pending. Decide it before resuming.`,
          { code: 'APPROVAL_STILL_PENDING' },
        );
      }
      if (approval.status !== 'approved') {
        state.status = 'cancelled';
        state.errorCode = 'GENERATOR_APPROVAL_REJECTED';
        state.errorMessage = `Approval "${approval.id}" (${approval.category}) was ${approval.status}.`;
        state.pendingApproval = undefined;
        state.updatedAt = createTimestamp();
        return this.toPublic(state);
      }
      state.approvedCategoriesThisRun.add(approval.category);
      state.pendingApproval = undefined;
    }

    if (options.feedback?.trim()) {
      state.feedbackHistory.push(options.feedback.trim());
    }
    if (options.skipRemainingPauses) {
      state.skipRemainingPauses = true;
    }
    state.pausedReason = undefined;
    state.status = 'running';
    state.updatedAt = createTimestamp();
    await this.drive(state, options.token ?? state.request.token);
    return this.toPublic(state);
  }

  public async retryFailedStage(
    runId: string,
    options: { readonly token?: CancellationToken } = {},
  ): Promise<AutonomousGeneratorRun> {
    const state = this.requireRun(runId);
    if (state.status !== 'failed') {
      throw new OperationalError(`Generator run "${runId}" is "${state.status}", not failed.`, {
        code: 'GENERATOR_NOT_FAILED',
      });
    }
    const failedIdx = state.stages.findIndex((s) => s.status === 'failed' || s.status === 'blocked');
    if (failedIdx === -1) {
      throw new OperationalError(`Generator run "${runId}" has no failed stage to retry.`, {
        code: 'GENERATOR_NO_FAILED_STAGE',
      });
    }
    state.nextStageCursor = failedIdx;
    state.errorCode = undefined;
    state.errorMessage = undefined;
    state.status = 'running';
    state.updatedAt = createTimestamp();
    await this.drive(state, options.token ?? state.request.token);
    return this.toPublic(state);
  }

  public cancel(runId: string, reason = 'Cancelled by caller'): AutonomousGeneratorRun {
    const state = this.requireRun(runId);
    if (state.status === 'completed' || state.status === 'cancelled') {
      return this.toPublic(state);
    }
    state.status = 'cancelled';
    state.errorCode = 'GENERATOR_CANCELLED';
    state.errorMessage = reason;
    state.pendingApproval = undefined;
    state.pausedReason = undefined;
    state.updatedAt = createTimestamp();
    return this.toPublic(state);
  }

  public pause(runId: string, reason = 'Paused by caller'): AutonomousGeneratorRun {
    const state = this.requireRun(runId);
    if (state.status !== 'running') {
      return this.toPublic(state);
    }
    state.status = 'paused';
    state.pausedReason = reason;
    state.updatedAt = createTimestamp();
    return this.toPublic(state);
  }

  private async drive(state: InternalRunState, token?: CancellationToken): Promise<void> {
    try {
      await this.driveInternal(state, token);
    } catch (error) {
      if (state.status === 'running') {
        const normalized = normalizeError(error, 'GENERATOR_HOOK_FAILED');
        state.status = 'failed';
        state.errorCode = normalized.code;
        state.errorMessage = normalized.message;
        state.updatedAt = createTimestamp();
      }
      throw error;
    }
  }

  private async driveInternal(state: InternalRunState, token?: CancellationToken): Promise<void> {
    const supervisedSet = new Set(
      state.request.supervisedCheckpoints ??
        AUTONOMOUS_GENERATOR_STAGES.filter((s) => s.defaultSupervisedCheckpoint).map((s) => s.id),
    );

    while (state.nextStageCursor < AUTONOMOUS_GENERATOR_STAGES.length) {
      if (state.status !== 'running') return;
      if (token?.isCancelled) {
        state.status = 'cancelled';
        state.errorCode = 'GENERATOR_CANCELLED';
        state.errorMessage = token.reason ?? 'Generation cancelled.';
        state.updatedAt = createTimestamp();
        return;
      }

      const stageDef = AUTONOMOUS_GENERATOR_STAGES[state.nextStageCursor]!;
      if (!this.shouldRunStage(stageDef, state)) {
        const skipped: StageExecutionRecord = {
          index: stageDef.index,
          id: stageDef.id,
          title: stageDef.title,
          group: stageDef.group,
          status: 'skipped',
          backing: 'skipped',
          summary: `Skipped in "${state.mode}" mode to preserve existing project structure.`,
          durationMs: 0,
          filesTouched: [],
          warnings: [],
          completedAt: createTimestamp(),
        };
        state.stages[state.nextStageCursor] = skipped;
        state.request.onStageUpdate?.(deepClone(skipped));
        state.nextStageCursor += 1;
        state.updatedAt = createTimestamp();
        continue;
      }

      const approvalNeeded = this.checkStageApprovalRequirement(stageDef, state);
      if (approvalNeeded) {
        const approval = this.approvals.request({
          projectId: state.projectId ?? slugifyName(state.projectName),
          action: stageDef.id,
          category: approvalNeeded.category,
          reason: approvalNeeded.reason,
          requestedBy: state.request.principal.id,
          rawInput: { stageId: stageDef.id, projectName: state.projectName },
        });
        state.pendingApproval = approval;
        state.status = 'waiting_approval';
        state.pausedReason = approvalNeeded.reason;
        state.stages[state.nextStageCursor] = {
          ...state.stages[state.nextStageCursor]!,
          status: 'waiting_approval',
          summary: approvalNeeded.reason,
        };
        state.updatedAt = createTimestamp();
        state.request.onStageUpdate?.(deepClone(state.stages[state.nextStageCursor]!));
        return;
      }

      await this.deps.hooks?.execute(
        STANDARD_HOOK_POINTS.GENERATOR.BEFORE_STAGE,
        { runId: state.runId, stageId: stageDef.id, index: stageDef.index },
        { principal: state.request.principal, ...(state.projectId ? { projectId: state.projectId } : {}) },
      );

      const touchedThisStage: string[] = [];
      const warningsThisStage: string[] = [];
      let backing: StageBackingKind = 'deterministic_sdk';

      const writeFile = async (relPath: string, content: string): Promise<void> => {
        if (!state.projectId) {
          throw new OperationalError('Cannot write file before project workspace is provisioned.', {
            code: 'GENERATOR_NO_PROJECT',
          });
        }
        const fs = this.deps.projects.getFilesystem(state.projectId);
        await fs.writeText(relPath, content, { principal: state.request.principal });
        touchedThisStage.push(relPath);
        state.filesTouched.add(relPath);
      };

      const readFile = async (relPath: string): Promise<string | undefined> => {
        if (!state.projectId) return undefined;
        const fs = this.deps.projects.getFilesystem(state.projectId);
        if (!(await fs.exists(relPath, { principal: state.request.principal }))) return undefined;
        return fs.readText(relPath, { principal: state.request.principal });
      };

      const listFiles = async (): Promise<readonly string[]> => {
        if (!state.projectId) return [];
        const fs = this.deps.projects.getFilesystem(state.projectId);
        return fs.listFiles('', { principal: state.request.principal });
      };

      const measured = await measureExecution(async () => {
        try {
          const handlers = state.request.providers?.stageHandlers;
          const customHandler =
            handlers && Object.hasOwn(handlers, stageDef.id) ? handlers[stageDef.id] : undefined;
          if (customHandler) {
            const custom = await customHandler({
              runId: state.runId,
              ...(state.projectId ? { projectId: state.projectId } : {}),
              request: state.request,
              writeFile,
              readFile,
              listFiles,
            });
            backing = custom.backing ?? 'custom_handler';
            if (custom.warnings) warningsThisStage.push(...custom.warnings);
            return { ok: true as const, summary: custom.summary };
          }
          const summary = await this.executeBuiltinStage(stageDef, state, {
            writeFile,
            readFile,
            listFiles,
            warnings: warningsThisStage,
            setBacking: (b) => {
              backing = b;
            },
            ...(token ? { token } : {}),
          });
          return { ok: true as const, summary };
        } catch (error) {
          return { ok: false as const, error };
        }
      });

      if (!measured.result.ok) {
        const normalized = normalizeError(measured.result.error, 'GENERATOR_STAGE_FAILED');
        const isBlocked = measured.result.error instanceof ValdevraFrameworkUnavailableError;
        const record: StageExecutionRecord = {
          index: stageDef.index,
          id: stageDef.id,
          title: stageDef.title,
          group: stageDef.group,
          status: isBlocked ? 'blocked' : 'failed',
          backing,
          summary: normalized.message,
          durationMs: measured.durationMs,
          filesTouched: [...new Set(touchedThisStage)],
          warnings: warningsThisStage,
          error: normalized.message,
          completedAt: createTimestamp(),
        };
        state.stages[state.nextStageCursor] = record;
        state.status = 'failed';
        state.errorCode = normalized.code;
        state.errorMessage = normalized.message;
        state.updatedAt = createTimestamp();
        state.request.onStageUpdate?.(deepClone(record));
        return;
      }

      const gate = stageDef.gate ? state.gates.get(stageDef.gate) : undefined;
      if (gate && gate.status === 'failed') {
        const record: StageExecutionRecord = {
          index: stageDef.index,
          id: stageDef.id,
          title: stageDef.title,
          group: stageDef.group,
          status: 'failed',
          backing,
          summary: measured.result.summary,
          durationMs: measured.durationMs,
          filesTouched: [...new Set(touchedThisStage)],
          warnings: warningsThisStage,
          error: `Quality gate "${gate.id}" failed: ${gate.issues.join('; ')}`,
          completedAt: createTimestamp(),
        };
        state.stages[state.nextStageCursor] = record;
        state.status = 'failed';
        state.errorCode = 'QUALITY_GATE_FAILED';
        state.errorMessage = record.error;
        state.updatedAt = createTimestamp();
        await this.deps.hooks?.execute(
          STANDARD_HOOK_POINTS.GENERATOR.ON_GATE_FAILED,
          { runId: state.runId, gate },
          { principal: state.request.principal, ...(state.projectId ? { projectId: state.projectId } : {}) },
        );
        state.request.onStageUpdate?.(deepClone(record));
        return;
      }

      const completedRecord: StageExecutionRecord = {
        index: stageDef.index,
        id: stageDef.id,
        title: stageDef.title,
        group: stageDef.group,
        status: 'completed',
        backing,
        summary: measured.result.summary,
        durationMs: measured.durationMs,
        filesTouched: [...new Set(touchedThisStage)],
        warnings: warningsThisStage,
        completedAt: createTimestamp(),
      };
      state.stages[state.nextStageCursor] = completedRecord;
      state.updatedAt = createTimestamp();
      await this.deps.hooks?.execute(
        STANDARD_HOOK_POINTS.GENERATOR.AFTER_STAGE,
        { runId: state.runId, stage: completedRecord },
        { principal: state.request.principal, ...(state.projectId ? { projectId: state.projectId } : {}) },
      );
      await this.deps.events?.emit('generator:stageCompleted', {
        runId: state.runId,
        stageId: stageDef.id,
        index: stageDef.index,
        status: completedRecord.status,
      });
      state.request.onStageUpdate?.(deepClone(completedRecord));
      state.nextStageCursor += 1;

      const isLast = state.nextStageCursor >= AUTONOMOUS_GENERATOR_STAGES.length;
      if (!isLast && !state.skipRemainingPauses) {
        if (state.mode === 'interactive') {
          state.checkpoints.push({
            id: createId('chk'),
            afterStageIndex: stageDef.index,
            afterStageId: stageDef.id,
            createdAt: createTimestamp(),
            reason: `Interactive checkpoint after "${stageDef.title}".`,
          });
          state.status = 'paused';
          state.pausedReason = `Interactive mode paused after stage ${stageDef.index} (${stageDef.title}).`;
          state.updatedAt = createTimestamp();
          return;
        }
        if (state.mode === 'supervised' && supervisedSet.has(stageDef.id)) {
          state.checkpoints.push({
            id: createId('chk'),
            afterStageIndex: stageDef.index,
            afterStageId: stageDef.id,
            createdAt: createTimestamp(),
            reason: `Supervised review checkpoint after "${stageDef.title}".`,
          });
          state.status = 'paused';
          state.pausedReason = `Supervised checkpoint reached after "${stageDef.title}". Review and resume to continue.`;
          state.updatedAt = createTimestamp();
          return;
        }
      }
    }

    state.status = 'completed';
    state.updatedAt = createTimestamp();
    await this.deps.hooks?.execute(
      STANDARD_HOOK_POINTS.GENERATOR.AFTER_RUN,
      { runId: state.runId, projectId: state.projectId, status: state.status },
      { principal: state.request.principal, ...(state.projectId ? { projectId: state.projectId } : {}) },
    );
  }

  private shouldRunStage(def: GeneratorStageDefinition, state: InternalRunState): boolean {
    if (state.mode === 'targeted') return Boolean(def.runsInTargeted);
    if (state.mode === 'existing_project') return Boolean(def.runsInExisting);
    return true;
  }

  private checkStageApprovalRequirement(
    def: GeneratorStageDefinition,
    state: InternalRunState,
  ): { readonly category: ApprovalRequest['category']; readonly reason: string } | undefined {
    const requested = new Set(state.request.approvalCategories ?? []);
    if (def.id === '08-system-architecture' && requested.has('architecture') && !state.approvedCategoriesThisRun.has('architecture')) {
      return { category: 'architecture', reason: 'Approval required before locking system architecture.' };
    }
    if (def.id === '11-data-schema' && requested.has('migration') && !state.approvedCategoriesThisRun.has('migration')) {
      return { category: 'migration', reason: 'Approval required before applying schema/migration changes.' };
    }
    if (def.id === '19-feature-workflows' && state.request.destructiveChanges && state.request.destructiveChanges.length > 0 && !state.approvedCategoriesThisRun.has('destructive')) {
      return {
        category: 'destructive',
        reason: `Approval required for ${state.request.destructiveChanges.length} destructive file change(s).`,
      };
    }
    if (def.id === '20-package-manifest' && requested.has('dependency') && !state.approvedCategoriesThisRun.has('dependency')) {
      return { category: 'dependency', reason: 'Approval required before writing dependency manifests.' };
    }
    if (def.id === '28-deployment-readiness' && (state.request.targetEnvironment === 'production' || requested.has('production')) && !state.approvedCategoriesThisRun.has('production')) {
      return { category: 'production', reason: 'Approval required before marking production deployment readiness.' };
    }
    return undefined;
  }

  private setGate(state: InternalRunState, report: QualityGateReport): void {
    state.gates.set(report.id, report);
  }

  private async executeBuiltinStage(
    def: GeneratorStageDefinition,
    state: InternalRunState,
    ctx: {
      readonly writeFile: (path: string, content: string) => Promise<void>;
      readonly readFile: (path: string) => Promise<string | undefined>;
      readonly listFiles: () => Promise<readonly string[]>;
      readonly warnings: string[];
      readonly setBacking: (backing: StageBackingKind) => void;
      readonly token?: CancellationToken;
    },
  ): Promise<string> {
    const slug = slugifyName(state.projectName);
    const displayName = toSingleLine(state.projectName);
    switch (def.id) {
      case '01-idea-intake': {
        state.normalizedIdea = [state.request.idea.trim(), ...state.feedbackHistory].join(' | ');
        return `Normalized intake for "${state.projectName}" (${state.mode} mode, ${state.complexity} complexity).`;
      }
      case '02-requirements-analysis': {
        const baseReqs = [
          `Deliver "${state.projectName}": ${state.request.idea.trim()}`,
          ...(state.request.features ?? []).map((f) => `Support feature: ${f.trim()}`),
        ].filter(Boolean);
        state.requirements = baseReqs;
        const ok = baseReqs.length > 0 && state.request.idea.trim().length >= 4;
        this.setGate(state, {
          id: 'requirements',
          stageId: def.id,
          status: ok ? 'passed' : 'failed',
          summary: ok
            ? `Validated ${baseReqs.length} requirement(s).`
            : 'Requirements are too sparse to proceed safely.',
          issues: ok ? [] : ['Idea description must be at least 4 characters.'],
          requiresExternalExecution: false,
        });
        ctx.setBacking('deterministic_default');
        return `Derived ${baseReqs.length} structured requirement(s) via deterministic parser.`;
      }
      case '03-domain-modeling': {
        state.entities = inferEntities(state.projectName, state.normalizedIdea, state.request.features ?? []);
        ctx.setBacking('deterministic_default');
        return `Identified ${state.entities.length} core domain entit(y/ies): ${state.entities.join(', ')}.`;
      }
      case '04-scope-and-constraints': {
        return 'Recorded web-only SDK constraints: dependency installation, native test execution, and live deployments require an external host/provider.';
      }
      case '05-execution-plan': {
        const activeStages = AUTONOMOUS_GENERATOR_STAGES.filter((s) => this.shouldRunStage(s, state));
        const groups: GeneratorStageGroup[] = ['discovery', 'architecture', 'contracts', 'implementation', 'verification', 'delivery'];
        const tasks = groups
          .filter((g) => activeStages.some((s) => s.group === g))
          .map((g, idx, arr) => ({
            id: `phase-${g}`,
            title: `Complete ${g} phase`,
            dependsOn: idx > 0 ? [`phase-${arr[idx - 1]!}`] : [],
          }));
        state.plan = this.planner.createPlan({
          projectId: state.projectId ?? slug,
          objective: state.normalizedIdea,
          tasks,
        });
        return `Created validated DAG plan (${state.plan.id}) with ${tasks.length} sequential phase task(s).`;
      }
      case '06-team-formation': {
        state.team = buildTeamForComplexity(state.complexity);
        if (this.deps.agentRuntime) {
          for (const member of state.team) {
            if (!this.deps.agentRuntime.registry.has(member.agentId)) {
              const defAgent: AgentDefinition = {
                id: member.agentId,
                name: member.name,
                role: member.role,
                type: member.role === 'coder' ? 'coder' : member.role === 'reviewer' ? 'reviewer' : member.role === 'planner' ? 'planner' : 'verifier',
                description: member.responsibility,
                allowedTools: [],
              };
              this.deps.agentRuntime.registry.register(defAgent);
            }
          }
        }
        return `Formed ${state.team.length}-member right-sized team (${state.team.map((m) => m.role).join(', ')}).`;
      }
      case '07-technology-selection': {
        const requestedFw = state.request.framework?.toLowerCase();
        if (requestedFw === 'valdevra' || requestedFw === 'valdevra-js' || requestedFw === 'valdevra.js') {
          this.setGate(state, {
            id: 'architecture',
            stageId: def.id,
            status: 'failed',
            summary: 'Requested Valdevra.js framework adapter is blocked.',
            issues: ['No Valdevra.js source repository or API specification is present in this workspace.'],
            requiresExternalExecution: false,
          });
          throw new ValdevraFrameworkUnavailableError('autonomous-generator:technology-selection');
        }
        if (state.mode === 'existing_project' || state.mode === 'targeted') {
          const existing = state.projectId
            ? this.deps.projects.get(state.projectId, { principal: state.request.principal })
            : undefined;
          if (existing) {
            state.framework = existing.framework;
            return `Preserved existing project framework "${existing.framework}".`;
          }
        }
        const chosenBlueprintId =
          state.request.blueprintId ?? inferBlueprintId(state.normalizedIdea, requestedFw);
        const bp = this.deps.blueprints.compose(chosenBlueprintId);
        const adapter = this.deps.frameworks.get(bp.framework);
        if (adapter?.availability === 'blocked') {
          throw new ValdevraFrameworkUnavailableError(`blueprint:${chosenBlueprintId}`);
        }
        state.blueprintId = chosenBlueprintId;
        state.framework = requestedFw ?? bp.framework;
        return `Selected blueprint "${chosenBlueprintId}" targeting framework "${state.framework}".`;
      }
      case '08-system-architecture': {
        const hasFw = Boolean(state.framework);
        this.setGate(state, {
          id: 'architecture',
          stageId: def.id,
          status: hasFw ? 'passed' : 'failed',
          summary: hasFw
            ? `Architecture confirmed: ${state.framework} with ${state.entities.length} domain entit(y/ies).`
            : 'No target framework resolved.',
          issues: hasFw ? [] : ['Framework selection is missing.'],
          requiresExternalExecution: false,
        });
        ctx.setBacking('deterministic_default');
        return `Specified layered architecture (domain, contracts, ui/api, features) for "${state.framework}".`;
      }
      case '09-project-workspace': {
        if (state.projectId) {
          const existing = this.deps.projects.get(state.projectId, {
            principal: state.request.principal,
          });
          if (!existing) {
            throw new OperationalError(`Existing project "${state.projectId}" not found.`, {
              code: 'PROJECT_NOT_FOUND',
            });
          }
          state.framework = state.framework ?? existing.framework;
          return `Loaded existing project "${existing.name}" (${existing.id}).`;
        }
        const created = await this.deps.projects.create(
          {
            name: state.projectName,
            description: state.request.idea.trim(),
            framework: state.framework ?? 'react-vite',
            tags: ['autonomous-generated', state.mode],
          },
          { principal: state.request.principal },
        );
        await this.deps.projects.initialize(created.id, { principal: state.request.principal });
        state.projectId = created.id;
        return `Created and initialized project "${created.name}" (${created.id}).`;
      }
      case '10-repository-indexing': {
        const project = this.requireProject(state);
        const fs = this.deps.projects.getFilesystem(project.id);
        const snapshot = await fs.snapshotFiles({ principal: state.request.principal });
        const files = Object.keys(snapshot).sort();
        state.technologyProfile = await this.deps.technology.detect({
          files,
          readFile: (p) => snapshot[p],
        });
        state.projectSummary = await this.intelligence.summarizeProject(project, files);
        state.symbolIndex = indexProjectFiles(snapshot);
        for (const filePath of files.slice(0, 40)) {
          const content = snapshot[filePath];
          if (content && content.trim()) {
            this.knowledge.ingest({
              id: `${project.id}:${filePath}`,
              projectId: project.id,
              source: filePath,
              content,
            });
          }
        }
        return `Indexed ${files.length} file(s); detected ${state.technologyProfile.languages.length} language(s), ${state.technologyProfile.frameworks.length} framework(s).`;
      }
      case '11-data-schema': {
        const entities = state.entities.length > 0 ? state.entities : ['Record'];
        const schemaContent = [
          `// Generated domain schema contracts for ${displayName}`,
          ...entities.map(
            (entity) =>
              `export interface ${entity} {\n  readonly id: string;\n  readonly name: string;\n  readonly createdAt: string;\n  readonly updatedAt: string;\n}\n\nexport function is${entity}(value: unknown): value is ${entity} {\n  if (typeof value !== 'object' || value === null) return false;\n  const rec = value as Record<string, unknown>;\n  return typeof rec['id'] === 'string' && typeof rec['name'] === 'string';\n}\n`,
          ),
        ].join('\n');
        await ctx.writeFile('src/domain/types.ts', schemaContent);
        this.setGate(state, {
          id: 'data-contracts',
          stageId: def.id,
          status: 'passed',
          summary: `Generated typed contracts & runtime guards for ${entities.length} entit(y/ies).`,
          issues: [],
          requiresExternalExecution: false,
        });
        ctx.setBacking('deterministic_default');
        return `Wrote src/domain/types.ts with ${entities.length} entity interface(s) and type guard(s).`;
      }
      case '12-api-contracts': {
        const entities = state.entities.length > 0 ? state.entities : ['Record'];
        const lines = [
          `// Generated API operation contracts for ${displayName}`,
          `export interface ApiListResponse<T> {\n  readonly items: readonly T[];\n  readonly total: number;\n}\n`,
          `export const API_ENDPOINTS = {`,
          `  health: { method: 'GET', path: '/api/health' },`,
          ...entities.map((e) => {
            const key = e.charAt(0).toLowerCase() + e.slice(1);
            return `  list${e}s: { method: 'GET', path: '/api/${key}s' },\n  create${e}: { method: 'POST', path: '/api/${key}s' },`;
          }),
          `} as const;\n`,
        ];
        await ctx.writeFile('src/api/contracts.ts', lines.join('\n'));
        ctx.setBacking('deterministic_default');
        return `Wrote src/api/contracts.ts for health and ${entities.length} domain resource(s).`;
      }
      case '13-auth-and-rbac': {
        const content = `export const APP_ROLES = ['viewer', 'editor', 'admin'] as const;\nexport type AppRole = (typeof APP_ROLES)[number];\n`;
        await ctx.writeFile('src/security/roles.ts', content);
        ctx.setBacking('deterministic_default');
        return 'Wrote default least-privilege role contract at src/security/roles.ts.';
      }
      case '14-config-and-env': {
        const existing = await ctx.readFile('.env.example');
        if (existing === undefined) {
          await ctx.writeFile(
            '.env.example',
            `# Environment configuration template for ${displayName}\n# Replace placeholder values in a local untracked .env file.\nAPP_ENV=development\nAPP_PORT=3000\n`,
          );
        }
        return 'Generated secret-free .env.example template.';
      }
      case '15-scaffold-blueprint': {
        if (!state.blueprintId || !state.projectId) {
          return 'No blueprint specified; skipped blueprint scaffolding.';
        }
        const report = await this.deps.blueprints.applyToProject(
          state.blueprintId,
          state.projectId,
          {
            projectManager: this.deps.projects,
            capabilityRegistry: this.deps.capabilities,
            generator: this.deps.generator,
            principal: state.request.principal,
          },
          { projectName: state.projectName },
          { conflictStrategy: 'skip', ...(ctx.token ? { token: ctx.token } : {}) },
        );
        for (const tr of report.templateReports) {
          for (const written of tr.writtenPaths) {
            state.filesTouched.add(written);
          }
        }
        return `Applied blueprint "${state.blueprintId}" (enabled ${report.enabledCapabilities.length} capabilit(y/ies)).`;
      }
      case '16-core-domain-code': {
        const primary = state.entities[0] ?? 'Record';
        const content = `import type { ${primary} } from './types.ts';\n\nexport function create${primary}(id: string, name: string, now = new Date().toISOString()): ${primary} {\n  if (!name.trim()) {\n    throw new Error('${primary} name must be non-empty.');\n  }\n  return { id, name: name.trim(), createdAt: now, updatedAt: now };\n}\n`;
        await ctx.writeFile('src/domain/factories.ts', content);
        ctx.setBacking('deterministic_default');
        return `Wrote deterministic domain factory module src/domain/factories.ts for ${primary}.`;
      }
      case '17-backend-services': {
        const content = `import { API_ENDPOINTS } from './contracts.ts';\n\nexport function describeApiService() {\n  return {\n    service: ${JSON.stringify(state.projectName)},\n    endpoints: Object.values(API_ENDPOINTS),\n  };\n}\n`;
        await ctx.writeFile('src/api/service.ts', content);
        ctx.setBacking('deterministic_default');
        return 'Wrote src/api/service.ts descriptor module.';
      }
      case '18-frontend-shell': {
        const hasApp = (await ctx.readFile('src/App.tsx')) !== undefined;
        const hasHome = (await ctx.readFile('src/pages/Home.tsx')) !== undefined;
        if (!hasApp && !hasHome && state.framework !== 'nodejs') {
          await ctx.writeFile(
            'src/ui/shell.ts',
            `export const APP_SHELL = {\n  title: ${JSON.stringify(state.projectName)},\n  slug: ${JSON.stringify(slug)},\n  entities: ${JSON.stringify(state.entities)},\n} as const;\n`,
          );
          ctx.setBacking('deterministic_default');
          return 'Wrote src/ui/shell.ts baseline descriptor.';
        }
        return 'Verified existing frontend entry scaffold from blueprint.';
      }
      case '19-feature-workflows': {
        if (state.request.destructiveChanges && state.request.destructiveChanges.length > 0 && state.projectId) {
          const fs = this.deps.projects.getFilesystem(state.projectId);
          for (const change of state.request.destructiveChanges) {
            if (await fs.exists(change.path, { principal: state.request.principal })) {
              await fs.deleteFile(change.path, { principal: state.request.principal });
              state.filesTouched.add(change.path);
            }
          }
        }
        const features = state.request.features && state.request.features.length > 0
          ? state.request.features
          : [state.request.idea.trim()];
        if (state.mode === 'targeted' || state.mode === 'existing_project') {
          const updateId = slugifyName(features[0] ?? 'update').slice(0, 32);
          const targetPath = `src/features/${updateId}.ts`;
          await ctx.writeFile(
            targetPath,
            `// Targeted incremental feature module\nexport const FEATURE_SPEC = {\n  id: ${JSON.stringify(updateId)},\n  objective: ${JSON.stringify(state.request.idea.trim())},\n  features: ${JSON.stringify(features)},\n  updatedAt: ${JSON.stringify(createTimestamp())},\n} as const;\n`,
          );
          ctx.setBacking('deterministic_default');
          return `Wrote incremental feature module ${targetPath} without modifying unrelated project files.`;
        }
        await ctx.writeFile(
          'src/features/registry.ts',
          `export const REQUESTED_FEATURES = ${JSON.stringify(features, null, 2)} as const;\n`,
        );
        ctx.setBacking('deterministic_default');
        return `Wrote src/features/registry.ts covering ${features.length} feature(s).`;
      }
      case '20-package-manifest': {
        const bp = state.blueprintId ? this.deps.blueprints.compose(state.blueprintId) : undefined;
        const files = await ctx.listFiles();
        const hasJsx =
          state.framework === 'react-vite' ||
          state.framework === 'nextjs' ||
          files.some((file) => file.endsWith('.tsx') || file.endsWith('.jsx'));
        const existingPkg = await ctx.readFile('package.json');
        if (existingPkg === undefined) {
          const dependencies: Record<string, string> = { ...(bp?.dependencies ?? {}) };
          const devDependencies: Record<string, string> = {
            typescript: '^5.7.0',
            ...(bp?.devDependencies ?? {}),
          };
          if (hasJsx && Object.hasOwn(dependencies, 'react') && !Object.hasOwn(devDependencies, '@types/react')) {
            devDependencies['@types/react'] = '^19.0.0';
          }
          if (
            hasJsx &&
            Object.hasOwn(dependencies, 'react-dom') &&
            !Object.hasOwn(devDependencies, '@types/react-dom')
          ) {
            devDependencies['@types/react-dom'] = '^19.0.0';
          }
          const manifest = {
            name: slug,
            version: '0.1.0',
            private: true,
            type: 'module',
            scripts: {
              typecheck: 'tsc --noEmit',
            },
            dependencies,
            devDependencies,
          };
          await ctx.writeFile('package.json', `${JSON.stringify(manifest, null, 2)}\n`);
        }
        const existingTs = await ctx.readFile('tsconfig.json');
        if (existingTs === undefined) {
          const tsConfig = {
            compilerOptions: {
              target: 'ES2022',
              module: 'ESNext',
              moduleResolution: 'bundler',
              ...(hasJsx ? { lib: ['ES2022', 'DOM', 'DOM.Iterable'], jsx: 'react-jsx' } : {}),
              strict: true,
              skipLibCheck: true,
              noEmit: true,
              allowImportingTsExtensions: true,
            },
            include: ['src', 'tests'],
          };
          await ctx.writeFile('tsconfig.json', `${JSON.stringify(tsConfig, null, 2)}\n`);
        }
        ctx.warnings.push('Dependencies were written to package.json but not installed (external package manager required).');
        return 'Synthesized package.json and tsconfig.json manifests (install deferred to external host).';
      }
      case '21-change-impact': {
        const project = this.requireProject(state);
        const fs = this.deps.projects.getFilesystem(project.id);
        const snapshot = await fs.snapshotFiles({ principal: state.request.principal });
        state.symbolIndex = indexProjectFiles(snapshot);
        state.impactReport = computeImpact(project.id, state.symbolIndex, [...state.filesTouched]);
        return `Analyzed ${state.impactReport.totalIndexedFiles} file(s): ${state.impactReport.changedPaths.length} changed, ${state.impactReport.directlyAffected.length} directly impacted.`;
      }
      case '22-static-checks': {
        const project = this.requireProject(state);
        const fs = this.deps.projects.getFilesystem(project.id);
        const snapshot = await fs.snapshotFiles({ principal: state.request.principal });
        const fileSet = new Set(Object.keys(snapshot));
        const issues: string[] = [];
        for (const [filePath, content] of Object.entries(snapshot)) {
          if (filePath.endsWith('.json')) {
            const parsed = safeJsonParse<unknown>(content);
            if (!parsed.ok) issues.push(`Invalid JSON in ${filePath}: ${parsed.error}`);
          }
        }
        for (const entry of state.symbolIndex) {
          for (const imp of entry.relativeImports) {
            const candidates = [imp, `${imp}.ts`, `${imp}.tsx`, `${imp}.js`, imp.replace(/\.js$/, '.ts')];
            if (!candidates.some((c) => fileSet.has(c))) {
              ctx.warnings.push(`Unresolved relative import "${imp}" in ${entry.path}.`);
            }
          }
        }
        if (issues.length > 0) {
          throw new ValidationError(`Static checks failed: ${issues.join(' ')}`, {
            code: 'STATIC_CHECKS_FAILED',
            metadata: { issues },
          });
        }
        return `Validated ${fileSet.size} workspace file(s) and JSON manifests with 0 fatal errors.`;
      }
      case '23-build-verification': {
        const project = this.requireProject(state);
        const report = await this.deps.build.buildProject(this.deps.projects, project.id, {
          principal: state.request.principal,
          ...(ctx.token ? { token: ctx.token } : {}),
        });
        state.buildReport = report;
        this.setGate(state, {
          id: 'build',
          stageId: def.id,
          status: report.ok ? 'passed' : 'failed',
          summary: report.ok
            ? `Build succeeded (${report.artifact?.id ?? 'no artifact'}).`
            : `Build failed (${report.diagnostics.map((d) => d.message).join('; ')}).`,
          issues: report.ok ? [] : report.diagnostics.filter((d) => d.severity === 'error').map((d) => d.message),
          requiresExternalExecution: false,
        });
        return report.ok
          ? `BuildEngine passed and published artifact ${report.artifact?.id ?? 'bundle'}.`
          : 'BuildEngine reported errors.';
      }
      case '24-test-generation': {
        const primary = state.entities[0] ?? 'Record';
        const hasFactory = (await ctx.readFile('src/domain/factories.ts')) !== undefined;
        if (hasFactory) {
          await ctx.writeFile(
            'tests/verify.ts',
            `import { create${primary} } from '../src/domain/factories.ts';\n\nexport function runSmokeChecks(): { readonly passed: number; readonly failed: number } {\n  const sample = create${primary}('sample-1', 'Example');\n  if (sample.id !== 'sample-1' || sample.name !== 'Example') {\n    return { passed: 0, failed: 1 };\n  }\n  return { passed: 1, failed: 0 };\n}\n`,
          );
          ctx.setBacking('deterministic_default');
          return 'Wrote deterministic smoke verification module at tests/verify.ts.';
        }
        return 'No generated domain factory present; skipped smoke verification file.';
      }
      case '25-test-execution': {
        const project = this.requireProject(state);
        const files = await ctx.listFiles();
        if (state.request.providers?.testRunner) {
          ctx.setBacking('provider_backed');
          const summary = await state.request.providers.testRunner({ projectId: project.id, files });
          state.testSummary = summary;
          const ok = summary.failed === 0;
          this.setGate(state, {
            id: 'tests',
            stageId: def.id,
            status: ok ? 'passed' : 'failed',
            summary: `${summary.passed}/${summary.total} tests passed (${summary.failed} failed, ${summary.skipped} skipped).`,
            issues: (summary.failures ?? []).map((f) => `${f.name}: ${f.message}`),
            requiresExternalExecution: false,
          });
          return `Executed provider test runner: ${summary.passed}/${summary.total} passed.`;
        }
        ctx.setBacking('deterministic_default');
        const msg = 'No external test runner provider configured; native test execution did not run inside the browser SDK.';
        ctx.warnings.push(msg);
        if (state.request.requireExternalTestExecution) {
          this.setGate(state, {
            id: 'tests',
            stageId: def.id,
            status: 'failed',
            summary: msg,
            issues: [msg],
            requiresExternalExecution: true,
          });
          return msg;
        }
        this.setGate(state, {
          id: 'tests',
          stageId: def.id,
          status: 'passed_with_warnings',
          summary: 'Passed with warning: external test runner not configured.',
          issues: [msg],
          requiresExternalExecution: true,
        });
        return msg;
      }
      case '26-security-and-review': {
        const project = this.requireProject(state);
        const fs = this.deps.projects.getFilesystem(project.id);
        const snapshot = await fs.snapshotFiles({ principal: state.request.principal });
        const findings: SecurityFinding[] = [];
        for (const [filePath, content] of Object.entries(snapshot)) {
          if (filePath.endsWith('.md') || filePath.endsWith('.example')) continue;
          for (const rule of SECRET_SCAN_PATTERNS) {
            if (rule.regex.test(content)) {
              findings.push({
                filePath,
                severity: rule.severity,
                rule: rule.rule,
                message: rule.message,
              });
            }
          }
        }
        if (state.request.providers?.securityScanner) {
          ctx.setBacking('provider_backed');
          findings.push(...(await state.request.providers.securityScanner({ projectId: project.id, files: snapshot })));
        }
        if (state.request.providers?.codeReviewer) {
          ctx.setBacking('provider_backed');
          const review = await state.request.providers.codeReviewer({ projectId: project.id, files: snapshot });
          for (const f of review.findings) {
            findings.push({
              filePath: f.filePath,
              severity: f.severity === 'error' ? 'high' : f.severity === 'warning' ? 'medium' : 'low',
              rule: 'code-review',
              message: f.message,
            });
          }
        }
        state.securityFindings = findings;
        const high = findings.filter((f) => f.severity === 'high');
        this.setGate(state, {
          id: 'security',
          stageId: def.id,
          status: high.length > 0 ? 'failed' : findings.length > 0 ? 'passed_with_warnings' : 'passed',
          summary:
            high.length > 0
              ? `Blocked by ${high.length} high-severity security/review finding(s).`
              : findings.length > 0
                ? `Completed with ${findings.length} non-blocking finding(s).`
                : 'No security pattern violations detected.',
          issues: findings.map((f) => `[${f.severity}] ${f.filePath}: ${f.message}`),
          requiresExternalExecution: false,
        });
        return `Scanned ${Object.keys(snapshot).length} file(s): ${high.length} high, ${findings.length - high.length} medium/low finding(s).`;
      }
      case '27-docs-and-readme': {
        const files = await ctx.listFiles();
        const readme = [
          `# ${displayName}`,
          '',
          state.request.idea.trim(),
          '',
          `- **Framework**: \`${state.framework ?? 'unspecified'}\``,
          ...(state.blueprintId ? [`- **Blueprint**: \`${state.blueprintId}\``] : []),
          `- **Generated by**: Valdevra Web Studio SDK (VWS) Autonomous Application Generator`,
          '',
          '## Files',
          ...files.map((f) => `- \`${f}\``),
          '',
          '## Next External Steps',
          '1. Install dependencies with your preferred package manager (`npm install`, `pnpm install`, or `bun install`).',
          '2. Run `npm run typecheck` and execute your test suite in Node.js or CI.',
          '3. Supply a `.env` file copied from `.env.example` before running in a host environment.',
          '',
        ].join('\n');
        await ctx.writeFile('README.md', readme);
        return 'Wrote README.md documenting project files and required external setup steps.';
      }
      case '28-deployment-readiness': {
        const env = state.request.targetEnvironment ?? 'preview';
        ctx.warnings.push(`Deployment to "${env}" requires a configured host/cloud deployment provider; no live network deployment was executed.`);
        return `Recorded deployment readiness metadata for "${env}" environment.`;
      }
      case '29-delivery-report': {
        const project = this.requireProject(state);
        const implemented: DeliveryReportItem[] = [];
        const partiallyImplemented: DeliveryReportItem[] = [];
        const unimplemented: DeliveryReportItem[] = [];
        const externalReasons: string[] = [];
        const allWarnings: string[] = [];

        for (const st of state.stages) {
          if (st.id === '29-delivery-report' || st.id === '30-handover-checkpoint') continue;
          allWarnings.push(...st.warnings);
          if (st.status === 'skipped') {
            unimplemented.push({ stageId: st.id, title: st.title, reason: st.summary });
          } else if (st.status === 'completed') {
            if (st.backing === 'deterministic_default' || st.warnings.length > 0) {
              partiallyImplemented.push({
                stageId: st.id,
                title: st.title,
                reason:
                  st.warnings[0] ??
                  'Executed using deterministic local defaults rather than a live LLM or external tool provider.',
              });
            } else {
              implemented.push({ stageId: st.id, title: st.title, reason: st.summary });
            }
          } else {
            unimplemented.push({ stageId: st.id, title: st.title, reason: st.error ?? st.summary });
          }
        }
        externalReasons.push('Package installation (npm/pnpm/bun) requires an external host.');
        if (!state.request.providers?.testRunner) {
          externalReasons.push('Native test suite execution requires an external testRunner provider or CI host.');
        }
        externalReasons.push('Live remote deployment requires a configured DeploymentProvider / host runtime.');

        state.deliveryReport = {
          projectId: project.id,
          projectName: project.name,
          mode: state.mode,
          framework: state.framework ?? project.framework,
          ...(state.blueprintId ? { blueprintId: state.blueprintId } : {}),
          generatedAt: createTimestamp(),
          implemented,
          partiallyImplemented,
          unimplemented,
          filesCreatedOrUpdated: [...state.filesTouched].sort(),
          qualityGates: [...state.gates.values()],
          requiresExternalExecution: externalReasons,
          warnings: [...new Set(allWarnings)],
          honestyNotice:
            'This report separates fully executed SDK stages from deterministic-default stages and skipped/external-only steps. No live LLM call, package install, or production deployment was fabricated.',
        };
        return `Compiled honest DeliveryReport (${implemented.length} implemented, ${partiallyImplemented.length} partial/default, ${unimplemented.length} skipped/unimplemented).`;
      }
      case '30-handover-checkpoint': {
        state.checkpoints.push({
          id: createId('chk'),
          afterStageIndex: def.index,
          afterStageId: def.id,
          createdAt: createTimestamp(),
          reason: 'Final handover checkpoint.',
        });
        if (this.deps.memory && state.projectId) {
          await this.deps.memory.ingest(
            {
              scope: 'project',
              content: `Generated "${state.projectName}" (${state.framework ?? 'unknown'}) in ${state.mode} mode across ${state.filesTouched.size} file(s).`,
              tags: ['autonomous-generator', state.mode],
              importance: 0.8,
            },
            { projectId: state.projectId, agentId: 'vws-generator' },
          );
        }
        return `Recorded final handover checkpoint (${state.filesTouched.size} file(s) touched).`;
      }
      default:
        throw new OperationalError(`Unknown generator stage "${def.id}".`, {
          code: 'GENERATOR_UNKNOWN_STAGE',
        });
    }
  }

  private requireRun(runId: string): InternalRunState {
    const state = this.runs.get(runId);
    if (!state) {
      throw new OperationalError(`Autonomous generator run "${runId}" does not exist.`, {
        code: 'GENERATOR_RUN_NOT_FOUND',
      });
    }
    return state;
  }

  private requireProject(state: InternalRunState): ProjectRecord {
    if (!state.projectId) {
      throw new OperationalError('Generator run has no provisioned project.', {
        code: 'GENERATOR_NO_PROJECT',
      });
    }
    const project = this.deps.projects.get(state.projectId, { principal: state.request.principal });
    if (!project) {
      throw new OperationalError(`Project "${state.projectId}" does not exist.`, {
        code: 'PROJECT_NOT_FOUND',
      });
    }
    return project;
  }

  private toPublic(state: InternalRunState): AutonomousGeneratorRun {
    return {
      runId: state.runId,
      mode: state.mode,
      status: state.status,
      ...(state.projectId ? { projectId: state.projectId } : {}),
      projectName: state.projectName,
      ...(state.framework ? { framework: state.framework } : {}),
      ...(state.blueprintId ? { blueprintId: state.blueprintId } : {}),
      complexity: state.complexity,
      currentStageIndex: Math.min(state.nextStageCursor, AUTONOMOUS_GENERATOR_STAGES.length),
      totalStages: AUTONOMOUS_GENERATOR_STAGES.length,
      stages: state.stages.map((s) => deepClone(s)),
      qualityGates: [...state.gates.values()].map((g) => deepClone(g)),
      team: state.team.map((m) => ({ ...m })),
      ...(state.plan ? { plan: deepClone(state.plan) } : {}),
      ...(state.technologyProfile ? { technologyProfile: deepClone(state.technologyProfile) } : {}),
      ...(state.projectSummary ? { projectSummary: deepClone(state.projectSummary) } : {}),
      symbolIndex: state.symbolIndex.map((s) => deepClone(s)),
      ...(state.impactReport ? { impactReport: deepClone(state.impactReport) } : {}),
      ...(state.buildReport ? { buildReport: deepClone(state.buildReport) } : {}),
      ...(state.testSummary ? { testSummary: deepClone(state.testSummary) } : {}),
      securityFindings: state.securityFindings.map((f) => ({ ...f })),
      filesTouched: [...state.filesTouched].sort(),
      checkpoints: state.checkpoints.map((c) => ({ ...c })),
      ...(state.pendingApproval ? { pendingApproval: deepClone(state.pendingApproval) } : {}),
      ...(state.pausedReason ? { pausedReason: state.pausedReason } : {}),
      feedbackHistory: [...state.feedbackHistory],
      ...(state.deliveryReport ? { deliveryReport: deepClone(state.deliveryReport) } : {}),
      ...(state.errorCode ? { errorCode: state.errorCode } : {}),
      ...(state.errorMessage ? { errorMessage: state.errorMessage } : {}),
      startedAt: state.startedAt,
      updatedAt: state.updatedAt,
    };
  }
}
