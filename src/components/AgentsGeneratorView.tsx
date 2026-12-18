import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AgentEvaluator,
  AgentRecorder,
  AgentReplayer,
  createStudioWorkspace,
  type AgentEvalDiff,
  type AgentEvalReport,
  type AgentEvent,
  type AgentReplayReport,
  type AgentRunResult,
  type ApprovalRequest,
  type AutonomousGeneratorMode,
  type AutonomousGeneratorRun,
  type GeneratorStageGroup,
  type MultiAgentRunResult,
  type QualityGateStatus,
  type ScopedMemorySearchResult,
  type StageExecutionStatus,
  type StudioWorkspace,
} from '@valdevra/valdevra-web-studio-sdk';

type AgentDemoMode = 'single' | 'sequential' | 'parallel' | 'loop' | 'dynamic';

interface AgentDemoSnapshot {
  readonly mode: AgentDemoMode;
  readonly status: string;
  readonly output: string;
  readonly stepsExecuted: number;
  readonly toolCallsExecuted: number;
  readonly durationMs: number;
  readonly pendingApproval?: ApprovalRequest;
  readonly events: readonly AgentEvent[];
  readonly workingState: Readonly<Record<string, unknown>>;
  readonly longTermMemory: readonly ScopedMemorySearchResult[];
  readonly conflicts: readonly {
    readonly key: string;
    readonly values: readonly { readonly agentId: string; readonly value: unknown }[];
  }[];
  readonly errorMessage?: string;
}

interface EvaluationSnapshot {
  readonly routedModel: string;
  readonly routedProvider: string;
  readonly routedIsStub: boolean;
  readonly routedReason: string;
  readonly visionQueryMessage: string;
  readonly replay: AgentReplayReport;
  readonly baseline: AgentEvalReport;
  readonly candidate: AgentEvalReport;
  readonly diff: AgentEvalDiff;
}

const AGENT_MODES: readonly { readonly id: AgentDemoMode; readonly label: string }[] = [
  { id: 'single', label: 'Single' },
  { id: 'sequential', label: 'Sequential' },
  { id: 'parallel', label: 'Parallel' },
  { id: 'loop', label: 'Loop' },
  { id: 'dynamic', label: 'Dynamic' },
];

const STAGE_GROUPS: readonly { readonly id: 'all' | GeneratorStageGroup; readonly label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'discovery', label: 'Discovery' },
  { id: 'architecture', label: 'Architecture' },
  { id: 'contracts', label: 'Contracts' },
  { id: 'implementation', label: 'Implementation' },
  { id: 'verification', label: 'Verification' },
  { id: 'delivery', label: 'Delivery' },
];

const BLUEPRINT_OPTIONS: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'auto', label: 'Auto-detect from idea' },
  { id: 'saas-dashboard', label: 'SaaS Dashboard (react-vite)' },
  { id: 'api-service', label: 'API Service (nodejs)' },
  { id: 'blog-cms', label: 'Blog & CMS (nextjs)' },
  { id: 'ecommerce-store', label: 'E-Commerce Store (nextjs)' },
  { id: 'business-site', label: 'Business Site (react-vite)' },
];

const GENERATOR_MODES: readonly { readonly id: AutonomousGeneratorMode; readonly label: string }[] = [
  { id: 'autonomous', label: 'Autonomous (run all 30 stages)' },
  { id: 'supervised', label: 'Supervised (pause at checkpoints)' },
  { id: 'interactive', label: 'Interactive (pause after each stage)' },
];

const DEMO_PROJECT_ID = 'vws-workbench-agents';

function formatStatusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function statusClass(status: string): string {
  switch (status) {
    case 'completed':
    case 'passed':
    case 'approved':
      return 'text-emerald-700 font-medium';
    case 'waiting_approval':
    case 'paused':
    case 'passed_with_warnings':
      return 'text-amber-700 font-medium';
    case 'failed':
    case 'blocked':
    case 'rejected':
    case 'cancelled':
      return 'text-rose-700 font-medium';
    case 'running':
      return 'text-sky-700 font-medium';
    default:
      return 'text-slate-500';
  }
}

function gateLabel(status: QualityGateStatus): string {
  switch (status) {
    case 'passed':
      return 'Passed';
    case 'passed_with_warnings':
      return 'Passed with warnings';
    case 'failed':
      return 'Failed';
    default:
      return 'Pending';
  }
}

function stageLabel(status: StageExecutionStatus): string {
  return formatStatusLabel(status);
}

function summarizeMultiResult(res: MultiAgentRunResult): {
  readonly steps: number;
  readonly tools: number;
  readonly events: readonly AgentEvent[];
} {
  return {
    steps: res.results.reduce((sum, r) => sum + r.stepsExecuted, 0),
    tools: res.results.reduce((sum, r) => sum + r.toolCallsExecuted, 0),
    events: res.results.flatMap((r) => r.events),
  };
}

function pickInitialFile(files: Readonly<Record<string, string>>): string {
  const keys = Object.keys(files).sort();
  if (keys.includes('src/domain/types.ts')) return 'src/domain/types.ts';
  if (keys.includes('README.md')) return 'README.md';
  return keys[0] ?? '';
}

async function setupAgentWorkspace(): Promise<StudioWorkspace> {
  const ws = createStudioWorkspace({ name: 'VWS Agent Workbench', logLevel: 'warn' });
  await ws.start();

  ws.tools.registerTool({
    name: 'audit_notes',
    description: 'Record a structured engineering note without side effects.',
    requiresApproval: false,
    execute: (input) => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      return {
        recorded: true,
        topic: typeof payload['topic'] === 'string' ? payload['topic'] : 'general',
        checked: true,
      };
    },
  });

  ws.tools.registerTool({
    name: 'publish_release_note',
    description: 'Publish a staging release note (requires explicit operator approval).',
    requiresApproval: true,
    execute: (input) => {
      const payload = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      return {
        published: true,
        channel: typeof payload['channel'] === 'string' ? payload['channel'] : 'staging',
        summary: typeof payload['summary'] === 'string' ? payload['summary'] : 'Verified',
      };
    },
  });

  ws.agents.register({
    id: 'vws-solo-agent',
    name: 'Solo Engineer',
    role: 'engineer',
    type: 'tool_using',
    instructions: 'Invoke allowed tools deterministically and report concise outcomes.',
    allowedTools: ['audit_notes', 'publish_release_note'],
  });

  ws.agents.register({
    id: 'seq-planner',
    name: 'Planner',
    role: 'planner',
    type: 'custom',
    allowedTools: [],
    handler: ({ objective }) => ({
      output: `Plan ready for: ${objective}`,
      statePatch: { planReady: true, plannedSteps: 3 },
    }),
  });
  ws.agents.register({
    id: 'seq-builder',
    name: 'Builder',
    role: 'coder',
    type: 'custom',
    allowedTools: [],
    handler: () => ({
      output: 'Drafted domain types, service contract, and smoke check.',
      statePatch: { modulesDrafted: 3 },
    }),
  });
  ws.agents.register({
    id: 'seq-verifier',
    name: 'Verifier',
    role: 'verifier',
    type: 'custom',
    allowedTools: [],
    handler: ({ state }) => ({
      output: `Verified ${String(state['modulesDrafted'] ?? 0)} drafted module(s) with 0 contract errors.`,
      statePatch: { verificationPassed: true },
    }),
  });

  ws.agents.register({
    id: 'par-security',
    name: 'Security Reviewer',
    role: 'reviewer',
    type: 'custom',
    allowedTools: [],
    handler: () => ({
      output: 'No hardcoded secrets detected.',
      statePatch: { securityOk: true, releasePriority: 'high' },
    }),
  });
  ws.agents.register({
    id: 'par-docs',
    name: 'Docs Reviewer',
    role: 'reviewer',
    type: 'custom',
    allowedTools: [],
    handler: () => ({
      output: 'README covers external install and test commands.',
      statePatch: { docsOk: true, releasePriority: 'normal' },
    }),
  });

  ws.agents.register({
    id: 'loop-refiner',
    name: 'Refiner',
    role: 'coder',
    type: 'custom',
    allowedTools: [],
    handler: ({ state }) => {
      const iteration = typeof state['iteration'] === 'number' ? state['iteration'] : 1;
      const coverage = Math.min(100, iteration * 35);
      return {
        output: `Iteration ${iteration}: deterministic check coverage at ${coverage}%.`,
        statePatch: { coverage, lastIteration: iteration },
      };
    },
  });

  ws.agents.register({
    id: 'dyn-coord',
    name: 'Coordinator',
    role: 'coordinator',
    type: 'custom',
    allowedTools: [],
    handler: ({ state }) => {
      const step = typeof state['step'] === 'number' ? state['step'] : 1;
      if (step === 1) {
        return { output: 'Inspect existing module boundaries.', nextAgentId: 'dyn-research' };
      }
      if (step === 2) {
        return { output: 'Summarize migration notes.', nextAgentId: 'dyn-writer' };
      }
      return {
        output: 'Dynamic routing finished after research and summary passes.',
        nextAgentId: 'done',
      };
    },
  });
  ws.agents.register({
    id: 'dyn-research',
    name: 'Researcher',
    role: 'research',
    type: 'custom',
    allowedTools: [],
    handler: () => ({
      output: 'Found 2 exported contract entry points.',
      statePatch: { contractsFound: 2 },
    }),
  });
  ws.agents.register({
    id: 'dyn-writer',
    name: 'Writer',
    role: 'custom',
    type: 'custom',
    allowedTools: [],
    handler: () => ({
      output: 'Drafted concise changelog entry.',
      statePatch: { changelogReady: true },
    }),
  });

  await ws.agentMemory.ingest(
    {
      scope: 'project',
      content: 'Repository enforces strict acyclic ESM dependencies and zero Node builtins in browser packages.',
      tags: ['architecture', 'policy'],
      importance: 0.9,
    },
    { projectId: DEMO_PROJECT_ID, agentId: 'vws-solo-agent' },
  );
  await ws.agentMemory.ingest(
    {
      scope: 'project',
      content: 'Valdevra.js framework adapter stays blocked until external framework source is supplied.',
      tags: ['framework', 'honesty'],
      importance: 0.85,
    },
    { projectId: DEMO_PROJECT_ID, agentId: 'vws-solo-agent' },
  );

  return ws;
}

export function AgentsGeneratorView() {
  const projectNameId = useId();
  const ideaId = useId();
  const genModeId = useId();
  const blueprintIdAttr = useId();

  const agentWsRef = useRef<StudioWorkspace | null>(null);
  const genWsRef = useRef<StudioWorkspace | null>(null);

  // Section 1: Agent Runtime
  const [agentMode, setAgentMode] = useState<AgentDemoMode>('single');
  const [requireApproval, setRequireApproval] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentSnapshot, setAgentSnapshot] = useState<AgentDemoSnapshot | null>(null);

  // Section 2: Autonomous App Generator
  const [projectName, setProjectName] = useState('Acme Ledger');
  const [idea, setIdea] = useState(
    'Invoice tracking workspace with customer directory, payment ledger, and monthly reports.',
  );
  const [genMode, setGenMode] = useState<AutonomousGeneratorMode>('autonomous');
  const [blueprintId, setBlueprintId] = useState('auto');
  const [requireExternalTest, setRequireExternalTest] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [genBusy, setGenBusy] = useState(false);
  const [genRun, setGenRun] = useState<AutonomousGeneratorRun | null>(null);
  const [genFiles, setGenFiles] = useState<Readonly<Record<string, string>>>({});
  const [selectedFile, setSelectedFile] = useState('');
  const [stageGroup, setStageGroup] = useState<'all' | GeneratorStageGroup>('all');

  // Section 3: Evaluation & Replay
  const [evalBusy, setEvalBusy] = useState(false);
  const [evalSnapshot, setEvalSnapshot] = useState<EvaluationSnapshot | null>(null);

  useEffect(() => {
    return () => {
      void agentWsRef.current?.dispose();
      void genWsRef.current?.dispose();
    };
  }, []);

  const refreshGenFiles = async (ws: StudioWorkspace, run: AutonomousGeneratorRun) => {
    if (!run.projectId) {
      setGenFiles({});
      setSelectedFile('');
      return;
    }
    const fs = ws.projects.getFilesystem(run.projectId);
    const snapshot = await fs.snapshotFiles({ principal: ws.systemPrincipal });
    setGenFiles(snapshot);
    setSelectedFile((prev) => (prev && prev in snapshot ? prev : pickInitialFile(snapshot)));
  };

  const buildSingleSnapshot = async (
    ws: StudioWorkspace,
    mode: AgentDemoMode,
    res: AgentRunResult,
  ): Promise<AgentDemoSnapshot> => {
    const workingState = ws.agentSessions.getMergedState(res.sessionId);
    const events = ws.agentSessions.getEvents(res.sessionId);
    const longTermMemory = await ws.agentMemory.search(
      { scopes: ['project', 'agent'], limit: 10 },
      { projectId: DEMO_PROJECT_ID, agentId: res.agentId },
    );
    return {
      mode,
      status: res.status,
      output: res.output,
      stepsExecuted: res.stepsExecuted,
      toolCallsExecuted: res.toolCallsExecuted,
      durationMs: res.durationMs,
      ...(res.pendingApproval ? { pendingApproval: res.pendingApproval } : {}),
      events,
      workingState,
      longTermMemory,
      conflicts: [],
      ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
    };
  };

  const handleRunAgent = async () => {
    setAgentBusy(true);
    try {
      await agentWsRef.current?.dispose().catch(() => undefined);
      const ws = await setupAgentWorkspace();
      agentWsRef.current = ws;

      if (agentMode === 'single') {
        const objective = requireApproval
          ? '/tool publish_release_note {"channel":"staging","summary":"Release checklist verified"}'
          : '/tool audit_notes {"topic":"architecture-review"}';
        const res = await ws.agentRuntime.run({
          agentId: 'vws-solo-agent',
          projectId: DEMO_PROJECT_ID,
          objective,
          principal: ws.systemPrincipal,
          initialState: { runMode: 'single', approvalToggle: requireApproval },
        });
        ws.agentSessions.setState(res.sessionId, 'project', 'workspaceTier', 'browser-local');
        setAgentSnapshot(await buildSingleSnapshot(ws, 'single', res));
        return;
      }

      let multi: MultiAgentRunResult;
      if (agentMode === 'sequential') {
        multi = await ws.agentRuntime.runSequential({
          agentIds: ['seq-planner', 'seq-builder', 'seq-verifier'],
          projectId: DEMO_PROJECT_ID,
          objective: 'Prepare typed module scaffold',
          principal: ws.systemPrincipal,
          initialState: { pipeline: 'plan-build-verify' },
        });
      } else if (agentMode === 'parallel') {
        multi = await ws.agentRuntime.runParallel({
          agentIds: ['par-security', 'par-docs'],
          projectId: DEMO_PROJECT_ID,
          objective: 'Review release readiness in parallel',
          principal: ws.systemPrincipal,
        });
      } else if (agentMode === 'loop') {
        multi = await ws.agentRuntime.runLoop({
          agentId: 'loop-refiner',
          projectId: DEMO_PROJECT_ID,
          objective: 'Refine deterministic test coverage',
          principal: ws.systemPrincipal,
          maxIterations: 5,
          shouldStop: (_res, _iter, state) =>
            typeof state['coverage'] === 'number' && state['coverage'] >= 90,
        });
      } else {
        multi = await ws.agentRuntime.runDynamic({
          coordinatorAgentId: 'dyn-coord',
          workerAgentIds: ['dyn-research', 'dyn-writer'],
          projectId: DEMO_PROJECT_ID,
          objective: 'Inspect contracts and draft changelog',
          principal: ws.systemPrincipal,
          maxSteps: 5,
        });
      }

      const lastSessionId = multi.results.at(-1)?.sessionId;
      if (lastSessionId) {
        ws.agentSessions.setState(lastSessionId, 'project', 'workspaceTier', 'browser-local');
      }
      const sessionMerged = lastSessionId ? ws.agentSessions.getMergedState(lastSessionId) : {};
      const longTermMemory = await ws.agentMemory.search(
        { scopes: ['project', 'agent'], limit: 10 },
        { projectId: DEMO_PROJECT_ID, agentId: 'vws-solo-agent' },
      );
      const totals = summarizeMultiResult(multi);
      setAgentSnapshot({
        mode: agentMode,
        status: multi.status,
        output: multi.output,
        stepsExecuted: totals.steps,
        toolCallsExecuted: totals.tools,
        durationMs: multi.durationMs,
        events: totals.events,
        workingState: { ...sessionMerged, ...multi.mergedState },
        longTermMemory,
        conflicts: multi.conflicts,
        ...(multi.errorMessage ? { errorMessage: multi.errorMessage } : {}),
      });
    } catch (error) {
      setAgentSnapshot({
        mode: agentMode,
        status: 'failed',
        output: '',
        stepsExecuted: 0,
        toolCallsExecuted: 0,
        durationMs: 0,
        events: [],
        workingState: {},
        longTermMemory: [],
        conflicts: [],
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setAgentBusy(false);
    }
  };

  const handleAgentApproval = async (approved: boolean) => {
    const ws = agentWsRef.current;
    const pending = agentSnapshot?.pendingApproval;
    if (!ws || !pending) return;
    setAgentBusy(true);
    try {
      ws.agentApprovals.decide(pending.id, {
        approved,
        decidedBy: ws.systemPrincipal.id,
        note: approved ? 'Approved in VWS workbench' : 'Rejected in VWS workbench',
      });
      const resumed = await ws.agentRuntime.resume({
        approvalId: pending.id,
        principal: ws.systemPrincipal,
      });
      setAgentSnapshot(await buildSingleSnapshot(ws, agentSnapshot.mode, resumed));
    } finally {
      setAgentBusy(false);
    }
  };

  const handleResetAgent = async () => {
    await agentWsRef.current?.dispose().catch(() => undefined);
    agentWsRef.current = null;
    setAgentSnapshot(null);
  };

  const handleStartGenerator = async () => {
    if (!projectName.trim()) {
      setGenError('Enter a project name before starting generation.');
      return;
    }
    if (!idea.trim()) {
      setGenError('Enter an application idea before starting generation.');
      return;
    }
    setGenError(null);
    setGenBusy(true);
    try {
      await genWsRef.current?.dispose().catch(() => undefined);
      const ws = createStudioWorkspace({ name: 'VWS Generator Workbench', logLevel: 'warn' });
      await ws.start();
      genWsRef.current = ws;

      const run = await ws.autonomousGenerator.start({
        projectName: projectName.trim(),
        idea: idea.trim(),
        mode: genMode,
        ...(blueprintId !== 'auto' ? { blueprintId } : {}),
        requireExternalTestExecution: requireExternalTest,
        principal: ws.systemPrincipal,
      });
      setGenRun(run);
      await refreshGenFiles(ws, run);
    } catch (error) {
      setGenError(error instanceof Error ? error.message : String(error));
    } finally {
      setGenBusy(false);
    }
  };

  const handleResumeGenerator = async (skipRemainingPauses: boolean) => {
    const ws = genWsRef.current;
    if (!ws || !genRun) return;
    setGenBusy(true);
    setGenError(null);
    try {
      const next = await ws.autonomousGenerator.resume(genRun.runId, { skipRemainingPauses });
      setGenRun(next);
      await refreshGenFiles(ws, next);
    } catch (error) {
      setGenError(error instanceof Error ? error.message : String(error));
    } finally {
      setGenBusy(false);
    }
  };

  const handleGeneratorApproval = async (approved: boolean) => {
    const ws = genWsRef.current;
    if (!ws || !genRun?.pendingApproval) return;
    setGenBusy(true);
    setGenError(null);
    try {
      ws.agentApprovals.decide(genRun.pendingApproval.id, {
        approved,
        decidedBy: ws.systemPrincipal.id,
        note: approved ? 'Approved in VWS workbench' : 'Rejected in VWS workbench',
      });
      const next = await ws.autonomousGenerator.resume(genRun.runId);
      setGenRun(next);
      await refreshGenFiles(ws, next);
    } catch (error) {
      setGenError(error instanceof Error ? error.message : String(error));
    } finally {
      setGenBusy(false);
    }
  };

  const handleCancelGenerator = () => {
    const ws = genWsRef.current;
    if (!ws || !genRun) return;
    const cancelled = ws.autonomousGenerator.cancel(genRun.runId, 'Cancelled from workbench.');
    setGenRun(cancelled);
  };

  const handleRunEvaluation = async () => {
    setEvalBusy(true);
    const ws = createStudioWorkspace({ name: 'VWS Evaluation Workbench', logLevel: 'warn' });
    try {
      await ws.start();
      const route = ws.modelRouter.route({
        requiresTools: true,
        requiresStructuredOutput: true,
        preferredLatencyTier: 'fast',
      });

      let visionQueryMessage = 'Matched a vision-capable model.';
      try {
        ws.modelRouter.route({ requiresVision: true });
      } catch (err) {
        visionQueryMessage = err instanceof Error ? err.message : String(err);
      }

      const recorder = new AgentRecorder();
      ws.agentRuntime.usePlugin(recorder.createPlugin());
      ws.tools.registerTool({
        name: 'lookup_status',
        description: 'Return static local contract status for a named service.',
        requiresApproval: false,
        execute: (input) => {
          const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
          return { service: rec['service'] ?? 'core', state: 'healthy' };
        },
      });
      ws.agents.register({
        id: 'eval-agent',
        name: 'Evaluation Agent',
        role: 'verifier',
        type: 'tool_using',
        allowedTools: ['lookup_status'],
      });

      const runRes = await ws.agentRuntime.run({
        agentId: 'eval-agent',
        projectId: DEMO_PROJECT_ID,
        objective: '/tool lookup_status {"service":"billing"}',
        principal: ws.systemPrincipal,
      });
      const trace = recorder.getTrace(runRes.sessionId);
      const replay = new AgentReplayer().replay(trace);

      const evaluator = new AgentEvaluator();
      const baseline = evaluator.evaluate({
        id: 'vws-baseline',
        name: 'Baseline (pre-tool check)',
        cases: [
          {
            id: 'case-status',
            description: 'Run completes with terminal status',
            status: 'completed',
            actualOutput: runRes.output,
          },
          {
            id: 'case-tool',
            description: 'Calls lookup_status tool',
            expectedTools: ['lookup_status'],
            actualTools: [],
            actualOutput: runRes.output,
          },
          {
            id: 'case-latency',
            description: 'Finishes within 2000ms budget',
            durationMs: runRes.durationMs,
            maxLatencyMs: 2000,
            actualOutput: runRes.output,
          },
        ],
      });

      const actualTools = trace.entries
        .filter((e) => e.kind === 'tool' && typeof e.data['toolName'] === 'string')
        .map((e) => String(e.data['toolName']));

      const candidate = evaluator.evaluate({
        id: 'vws-candidate',
        name: 'Candidate (recorded run)',
        cases: [
          {
            id: 'case-status',
            description: 'Run completes with terminal status',
            status: runRes.status,
            actualOutput: runRes.output,
          },
          {
            id: 'case-tool',
            description: 'Calls lookup_status tool',
            expectedTools: ['lookup_status'],
            actualTools,
            actualOutput: runRes.output,
          },
          {
            id: 'case-latency',
            description: 'Finishes within 2000ms budget',
            durationMs: runRes.durationMs,
            maxLatencyMs: 2000,
            actualOutput: runRes.output,
          },
        ],
      });

      setEvalSnapshot({
        routedModel: route.model.id,
        routedProvider: route.provider.displayName,
        routedIsStub: route.provider.isTestStub,
        routedReason: route.reason,
        visionQueryMessage,
        replay,
        baseline,
        candidate,
        diff: evaluator.compareReports(baseline, candidate),
      });
    } finally {
      await ws.dispose().catch(() => undefined);
      setEvalBusy(false);
    }
  };

  const visibleStages = useMemo(() => {
    if (!genRun) return [];
    if (stageGroup === 'all') return genRun.stages;
    return genRun.stages.filter((s) => s.group === stageGroup);
  }, [genRun, stageGroup]);

  const sortedFilePaths = useMemo(() => Object.keys(genFiles).sort(), [genFiles]);
  const completedStageCount = genRun
    ? genRun.stages.filter((s) => s.status === 'completed').length
    : 0;

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <header className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <h1 className="text-xl font-semibold text-slate-900">
            Agents &amp; Autonomous Generator
          </h1>
          <div className="text-xs text-slate-500 font-mono tabular-nums">
            @valdevra/ai · @valdevra/valdevra-web-studio-sdk
          </div>
        </div>
        <p className="text-sm text-slate-600 max-w-3xl">
          Exercise the local agent runtime, approval pause and resume, multi-agent orchestration, the 30-stage autonomous application generator, trace replay, and dataset evaluation directly in the browser.
        </p>
        <p className="text-xs text-slate-500">
          Disclosure: uses <span className="font-mono text-slate-700">ContractTestAiProvider</span> (local deterministic stub, no live LLM calls). Sessions, memory, approvals, and generator runs are in-memory (<span className="font-mono text-slate-700">isDurableAcrossRestarts = false</span>).
        </p>
      </header>

      {/* Section 1: Agent Runtime & Orchestration */}
      <section aria-labelledby="agent-runtime-heading" className="bg-white border border-slate-200 rounded-lg">
        <div className="p-6 flex flex-wrap items-start justify-between gap-4 border-b border-slate-200">
          <div>
            <h2 id="agent-runtime-heading" className="text-base font-semibold text-slate-900">
              Agent Runtime &amp; Orchestration
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Compare single-agent tool loops and human-in-the-loop approvals against sequential, parallel, loop, and dynamic coordination.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRunAgent}
              disabled={agentBusy}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
            >
              {agentBusy ? 'Running...' : 'Run Agent'}
            </button>
            <button
              type="button"
              onClick={handleResetAgent}
              disabled={agentBusy || !agentSnapshot}
              className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
            >
              Reset
            </button>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div
            role="group"
            aria-label="Orchestration mode"
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg max-w-full"
          >
            {AGENT_MODES.map((m) => {
              const active = agentMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setAgentMode(m.id)}
                  className={`px-2.5 sm:px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 select-none cursor-pointer">
            <input
              type="checkbox"
              checked={requireApproval}
              disabled={agentMode !== 'single'}
              onChange={(e) => setRequireApproval(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600 disabled:opacity-50"
            />
            <span className={agentMode !== 'single' ? 'text-slate-400' : ''}>
              Require approval for sensitive tool
            </span>
          </label>
        </div>

        {!agentSnapshot ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm text-slate-600">
              No agent run recorded yet. Choose an orchestration mode and select Run Agent to inspect working state, long-term memory, and the event trace.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {agentSnapshot.pendingApproval && (
              <div
                data-testid="agent-approval-panel"
                role="region"
                aria-label="Pending tool approval"
                className="px-6 py-4 bg-amber-50/70 flex flex-wrap items-center justify-between gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-semibold text-amber-900">
                    Approval required before executing {agentSnapshot.pendingApproval.action}
                  </div>
                  <p className="text-xs text-amber-800 break-words">
                    {agentSnapshot.pendingApproval.reason} · Request{' '}
                    <span className="font-mono">{agentSnapshot.pendingApproval.id}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={agentBusy}
                    onClick={() => handleAgentApproval(true)}
                    className="px-3.5 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    Approve &amp; Resume
                  </button>
                  <button
                    type="button"
                    disabled={agentBusy}
                    onClick={() => handleAgentApproval(false)}
                    className="px-3.5 py-2 text-xs font-medium bg-white border border-rose-300 text-rose-700 rounded-lg hover:bg-rose-50 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                  >
                    Reject
                  </button>
                </div>
              </div>
            )}

            <dl className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200">
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Status</dt>
                <dd className={`mt-1 text-sm ${statusClass(agentSnapshot.status)}`} data-testid="agent-run-status">
                  {formatStatusLabel(agentSnapshot.status)}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Steps Executed</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {agentSnapshot.stepsExecuted}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Tool Calls</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {agentSnapshot.toolCallsExecuted}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Duration</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {agentSnapshot.durationMs} ms
                </dd>
              </div>
            </dl>

            <div className="px-6 py-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-700">Output</h3>
              <pre className="text-xs font-mono text-slate-800 whitespace-pre-wrap break-words bg-slate-50 p-3 rounded-md">
                {agentSnapshot.output || agentSnapshot.errorMessage || '(no output)'}
              </pre>
              {agentSnapshot.conflicts.length > 0 && (
                <p className="text-xs text-amber-700">
                  Parallel state conflict detected on{' '}
                  {agentSnapshot.conflicts
                    .map(
                      (c) =>
                        `${c.key} (${c.values.map((v) => `${v.agentId}=${String(v.value)}`).join(', ')})`,
                    )
                    .join('; ')}
                  .
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              <div className="p-6 space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Session Working State</h3>
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {Object.keys(agentSnapshot.workingState).length} key(s)
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-4 font-medium">Key</th>
                        <th className="py-2 font-medium">Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {Object.entries(agentSnapshot.workingState).map(([k, v]) => (
                        <tr key={k}>
                          <td className="py-2 pr-4 font-mono text-slate-800 whitespace-nowrap">{k}</td>
                          <td className="py-2 font-mono text-slate-600 break-all">{JSON.stringify(v)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="p-6 space-y-3">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Long-Term Scoped Memory</h3>
                  <span className="text-xs text-slate-500 font-mono tabular-nums">
                    {agentSnapshot.longTermMemory.length} record(s)
                  </span>
                </div>
                <ul className="divide-y divide-slate-100 text-xs">
                  {agentSnapshot.longTermMemory.map(({ record, score }) => (
                    <li key={record.id} className="py-2.5 space-y-1">
                      <p className="text-slate-800 leading-relaxed">{record.content}</p>
                      <div className="text-slate-500 font-mono tabular-nums">
                        scope: {record.scope} · tags: {record.tags.join(', ')} · score: {score}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="p-6 space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Event Trace</h3>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {agentSnapshot.events.length} event(s)
                </span>
              </div>
              <div className="overflow-x-auto max-h-60 overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="sticky top-0 z-10 bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 px-3 font-medium">Event</th>
                      <th className="py-2 px-3 font-medium">Agent</th>
                      <th className="py-2 px-3 font-medium">Payload Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {agentSnapshot.events.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2 px-3 font-mono text-slate-900 whitespace-nowrap">{ev.type}</td>
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">{ev.agentId}</td>
                        <td className="py-2 px-3 font-mono text-slate-600 break-all">
                          {ev.payload ? JSON.stringify(ev.payload) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Section 2: Autonomous App Generator (30 Stages) */}
      <section aria-labelledby="generator-heading" className="bg-white border border-slate-200 rounded-lg">
        <div className="p-6 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 id="generator-heading" className="text-base font-semibold text-slate-900">
              Autonomous App Generator (30 Stages)
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Run the staged lifecycle with checkpoints, 6 mandatory quality gates, real workspace scaffolding, and an honest delivery report.
            </p>
          </div>
          <button
            type="button"
            onClick={handleStartGenerator}
            disabled={genBusy}
            className="px-4 py-2 text-xs font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
          >
            {genBusy ? 'Generating...' : 'Generate Application'}
          </button>
        </div>

        <div className="p-6 bg-slate-50/70 border-b border-slate-200 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label htmlFor={projectNameId} className="block text-xs font-medium text-slate-700">
                Project Name
              </label>
              <input
                id={projectNameId}
                type="text"
                value={projectName}
                onChange={(e) => {
                  setProjectName(e.target.value);
                  if (genError) setGenError(null);
                }}
                placeholder="e.g. Acme Ledger"
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-1 focus:ring-sky-600"
              />
            </div>

            <div>
              <label htmlFor={genModeId} className="block text-xs font-medium text-slate-700">
                Mode
              </label>
              <select
                id={genModeId}
                value={genMode}
                onChange={(e) => setGenMode(e.target.value as AutonomousGeneratorMode)}
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-1 focus:ring-sky-600"
              >
                {GENERATOR_MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={blueprintIdAttr} className="block text-xs font-medium text-slate-700">
                Blueprint
              </label>
              <select
                id={blueprintIdAttr}
                value={blueprintId}
                onChange={(e) => setBlueprintId(e.target.value)}
                className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-1 focus:ring-sky-600"
              >
                {BLUEPRINT_OPTIONS.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={ideaId} className="block text-xs font-medium text-slate-700">
              Application Idea
            </label>
            <textarea
              id={ideaId}
              rows={2}
              value={idea}
              onChange={(e) => {
                setIdea(e.target.value);
                if (genError) setGenError(null);
              }}
              placeholder="Describe the domain, key screens, and required workflows."
              className="mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:outline-none focus:ring-1 focus:ring-sky-600"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={requireExternalTest}
                onChange={(e) => setRequireExternalTest(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-600"
              />
              <span>Require external test runner (fail gate if unconfigured)</span>
            </label>

            {genError && (
              <p role="alert" className="text-xs font-medium text-rose-700">
                {genError}
              </p>
            )}
          </div>
        </div>

        {!genRun ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm text-slate-600">
              Configure a project name and application idea above, then select Generate Application to scaffold files in an isolated in-memory workspace.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {(genRun.status === 'paused' || genRun.status === 'waiting_approval') && (
              <div className="px-6 py-4 bg-amber-50/70 flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <div className="text-xs font-semibold text-amber-900">
                    {genRun.status === 'waiting_approval' ? 'Approval gate paused execution' : 'Checkpoint paused execution'}
                  </div>
                  <p className="text-xs text-amber-800 break-words">
                    {genRun.pausedReason ?? 'Review completed stages before continuing.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {genRun.status === 'waiting_approval' ? (
                    <>
                      <button
                        type="button"
                        disabled={genBusy}
                        onClick={() => handleGeneratorApproval(true)}
                        className="px-3.5 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        Approve Stage
                      </button>
                      <button
                        type="button"
                        disabled={genBusy}
                        onClick={() => handleGeneratorApproval(false)}
                        className="px-3.5 py-2 text-xs font-medium bg-white border border-rose-300 text-rose-700 rounded-lg hover:bg-rose-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        Reject Stage
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={genBusy}
                        onClick={() => handleResumeGenerator(false)}
                        className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        Resume Next
                      </button>
                      <button
                        type="button"
                        disabled={genBusy}
                        onClick={() => handleResumeGenerator(true)}
                        className="px-3.5 py-2 text-xs font-medium bg-sky-600 text-white rounded-lg hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        Resume All
                      </button>
                      <button
                        type="button"
                        disabled={genBusy}
                        onClick={handleCancelGenerator}
                        className="px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}

            {genRun.status === 'failed' && genRun.errorMessage && (
              <div role="alert" className="px-6 py-4 bg-rose-50/70 text-xs text-rose-800">
                <span className="font-semibold">Run failed</span>
                {genRun.errorCode ? <span className="font-mono"> ({genRun.errorCode})</span> : null}:{' '}
                {genRun.errorMessage}
              </div>
            )}

            <dl className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200">
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Status</dt>
                <dd className={`mt-1 text-sm ${statusClass(genRun.status)}`} data-testid="generator-run-status">
                  {formatStatusLabel(genRun.status)}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Stages Completed</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {completedStageCount} / {genRun.totalStages}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Formed Team</dt>
                <dd className="mt-1 text-sm text-slate-900">
                  {genRun.team.length > 0 ? (
                    <span className="font-mono tabular-nums">{genRun.team.length}</span>
                  ) : (
                    <span className="text-xs text-slate-500">Forms at stage 6</span>
                  )}
                  {genRun.team.length > 0 && (
                    <span className="text-xs text-slate-500">
                      {' '}· {genRun.team.map((m) => m.name).join(', ')}
                    </span>
                  )}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Workspace Files</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {sortedFilePaths.length}
                </dd>
              </div>
            </dl>

            {/* Quality Gates */}
            <div className="p-6 space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">Quality Gates</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                      <th className="py-2 px-3 font-medium">Gate</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium">External Exec</th>
                      <th className="py-2 px-3 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {genRun.qualityGates.map((gate) => (
                      <tr key={gate.id}>
                        <td className="py-2 px-3 font-mono text-slate-900 whitespace-nowrap">{gate.id}</td>
                        <td className={`py-2 px-3 whitespace-nowrap ${statusClass(gate.status)}`}>
                          {gateLabel(gate.status)}
                        </td>
                        <td className="py-2 px-3 text-slate-600 whitespace-nowrap">
                          {gate.requiresExternalExecution ? 'Required' : 'No'}
                        </td>
                        <td className="py-2 px-3 text-slate-600">{gate.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Stage Progress */}
            <div className="p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-slate-900">Stage Progress</h3>
                <div
                  role="group"
                  aria-label="Filter stage group"
                  className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg max-w-full"
                >
                  {STAGE_GROUPS.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={stageGroup === g.id}
                      onClick={() => setStageGroup(g.id)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        stageGroup === g.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="sticky top-0 z-10 bg-slate-50">
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 px-3 font-medium">#</th>
                      <th className="py-2 px-3 font-medium">Stage</th>
                      <th className="py-2 px-3 font-medium">Group</th>
                      <th className="py-2 px-3 font-medium">Status</th>
                      <th className="py-2 px-3 font-medium">Summary</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleStages.map((stage) => (
                      <tr key={stage.id}>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {String(stage.index).padStart(2, '0')}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">
                          {stage.title}
                        </td>
                        <td className="py-2 px-3 text-slate-500 whitespace-nowrap">
                          {formatStatusLabel(stage.group)}
                        </td>
                        <td className={`py-2 px-3 whitespace-nowrap ${statusClass(stage.status)}`}>
                          {stageLabel(stage.status)}
                        </td>
                        <td className="py-2 px-3 text-slate-600">{stage.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Generated Files */}
            {sortedFilePaths.length > 0 && (
              <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                <div className="lg:col-span-4 p-6 space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">Generated Files</h3>
                    <span className="text-xs text-slate-500 font-mono tabular-nums">
                      {sortedFilePaths.length}
                    </span>
                  </div>
                  <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                    {sortedFilePaths.map((filePath) => {
                      const active = filePath === selectedFile;
                      return (
                        <li key={filePath}>
                          <button
                            type="button"
                            aria-pressed={active}
                            onClick={() => setSelectedFile(filePath)}
                            className={`w-full text-left px-2.5 py-2 text-xs font-mono truncate transition-colors ${
                              active
                                ? 'bg-sky-50 text-sky-800 font-semibold'
                                : 'text-slate-700 hover:bg-slate-50'
                            }`}
                          >
                            {filePath}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <div className="lg:col-span-8 p-6 space-y-3 min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold font-mono text-slate-900 truncate">
                      {selectedFile || 'Select a file'}
                    </h3>
                    <span className="text-xs text-slate-500 font-mono tabular-nums shrink-0">
                      {selectedFile ? `${(genFiles[selectedFile] ?? '').length} chars` : ''}
                    </span>
                  </div>
                  <pre
                    data-testid="generated-file-preview"
                    className="bg-slate-950 text-slate-100 text-xs font-mono p-4 rounded-md overflow-x-auto max-h-72 overflow-y-auto leading-relaxed"
                  >
                    {selectedFile ? genFiles[selectedFile] : ''}
                  </pre>
                </div>
              </div>
            )}

            {/* Honest Delivery Report */}
            {genRun.deliveryReport && (
              <div className="p-6 space-y-4">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-slate-900">Honest Delivery Report</h3>
                  <p className="text-xs text-slate-600">{genRun.deliveryReport.honestyNotice}</p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-xs">
                  <div className="space-y-2">
                    <div className="font-semibold text-emerald-700 font-mono tabular-nums">
                      Implemented ({genRun.deliveryReport.implemented.length})
                    </div>
                    <ul className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                      {genRun.deliveryReport.implemented.map((item) => (
                        <li key={item.stageId} className="py-1.5 text-slate-700">
                          <span className="font-medium text-slate-900">{item.title}</span> — {item.reason}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2">
                    <div className="font-semibold text-amber-700 font-mono tabular-nums">
                      Partial / Defaults ({genRun.deliveryReport.partiallyImplemented.length})
                    </div>
                    <ul className="divide-y divide-slate-100 max-h-48 overflow-y-auto">
                      {genRun.deliveryReport.partiallyImplemented.map((item) => (
                        <li key={item.stageId} className="py-1.5 text-slate-700">
                          <span className="font-medium text-slate-900">{item.title}</span> — {item.reason}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-3">
                    <div className="space-y-2">
                      <div className="font-semibold text-slate-700 font-mono tabular-nums">
                        Skipped Stages ({genRun.deliveryReport.unimplemented.length})
                      </div>
                      <ul className="divide-y divide-slate-100 max-h-28 overflow-y-auto">
                        {genRun.deliveryReport.unimplemented.length === 0 ? (
                          <li className="py-1.5 text-slate-500">No skipped stages in this run.</li>
                        ) : (
                          genRun.deliveryReport.unimplemented.map((item) => (
                            <li key={item.stageId} className="py-1.5 text-slate-700">
                              <span className="font-medium text-slate-900">{item.title}</span> — {item.reason}
                            </li>
                          ))
                        )}
                      </ul>
                    </div>
                    {genRun.deliveryReport.requiresExternalExecution.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-slate-100">
                        <div className="font-semibold text-amber-800 font-mono tabular-nums">
                          External Execution Required ({genRun.deliveryReport.requiresExternalExecution.length})
                        </div>
                        <ul className="divide-y divide-slate-100 max-h-32 overflow-y-auto">
                          {genRun.deliveryReport.requiresExternalExecution.map((req) => (
                            <li key={req} className="py-1.5 text-amber-800">
                              {req}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 3: Replay, Evaluation & Model Router */}
      <section aria-labelledby="evaluation-heading" className="bg-white border border-slate-200 rounded-lg">
        <div className="p-6 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 id="evaluation-heading" className="text-base font-semibold text-slate-900">
              Replay, Evaluation &amp; Model Router
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Query ModelRouter capability selection, replay a recorded agent trace with nondeterminism markers, and score evaluation cases.
            </p>
          </div>
          <button
            type="button"
            onClick={handleRunEvaluation}
            disabled={evalBusy}
            className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
          >
            {evalBusy ? 'Evaluating...' : 'Run Evaluation'}
          </button>
        </div>

        {!evalSnapshot ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm text-slate-600">
              Select Run Evaluation to test capability-based routing, deterministic replay, and dataset score comparison against a synthetic baseline.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200">
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Selected Model</dt>
                <dd className="mt-1 text-sm font-mono text-slate-900">{evalSnapshot.routedModel}</dd>
                <dd className="mt-0.5 text-xs text-slate-500">
                  {evalSnapshot.routedIsStub ? 'Local stub' : 'Registered provider'} · {evalSnapshot.routedReason}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Replayed Entries</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {evalSnapshot.replay.totalEntries}
                </dd>
                <dd className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                  {evalSnapshot.replay.nondeterministicCount} nondeterministic boundary
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Candidate Pass Rate</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-emerald-700 font-medium">
                  {Math.round(evalSnapshot.candidate.passRate * 100)}% ({evalSnapshot.candidate.passedCases}/
                  {evalSnapshot.candidate.totalCases})
                </dd>
                <dd className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                  Avg score {evalSnapshot.candidate.averageScore.toFixed(2)}
                </dd>
              </div>
              <div className="bg-white px-4 sm:px-6 py-4">
                <dt className="text-xs text-slate-500">Vs. Synthetic Baseline</dt>
                <dd className="mt-1 text-sm font-mono tabular-nums text-slate-900">
                  {evalSnapshot.diff.passRateDelta >= 0 ? '+' : ''}
                  {Math.round(evalSnapshot.diff.passRateDelta * 100)}%
                </dd>
                <dd className="mt-0.5 text-xs text-slate-500">
                  {evalSnapshot.diff.improvements.length} improved · {evalSnapshot.diff.regressions.length} regressed
                </dd>
              </div>
            </dl>

            <div className="px-6 py-3 text-xs text-slate-600 bg-slate-50/70">
              Vision capability check (<span className="font-mono">requiresVision: true</span>):{' '}
              <span className="text-slate-800">{evalSnapshot.visionQueryMessage}</span>
            </div>

            <div className="p-6 overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="py-2 px-3 font-medium">Case</th>
                    <th className="py-2 px-3 font-medium">Description</th>
                    <th className="py-2 px-3 font-medium text-right">Score</th>
                    <th className="py-2 px-3 font-medium text-right">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {evalSnapshot.candidate.results.map((r) => (
                    <tr key={r.caseId}>
                      <td className="py-2 px-3 font-mono text-slate-800 whitespace-nowrap">{r.caseId}</td>
                      <td className="py-2 px-3 text-slate-700">{r.description}</td>
                      <td className="py-2 px-3 font-mono tabular-nums text-right text-slate-800">
                        {r.score.toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right whitespace-nowrap ${
                          r.passed ? 'text-emerald-700 font-medium' : 'text-rose-700 font-medium'
                        }`}
                      >
                        {r.passed ? 'Passed' : 'Failed'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
