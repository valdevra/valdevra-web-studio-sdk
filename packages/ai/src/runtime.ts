import { LifecycleError, OperationalError, ValidationError, normalizeError } from '@valdevra/core';
import { AuthorizationError, type SecurityPrincipal } from '@valdevra/security';
import {
  createCancellationToken,
  createId,
  createTimestamp,
  deepClone,
  deepFreeze,
  deepMerge,
  measureExecution,
  redactObject,
  runWithConcurrency,
  safeJsonParse,
  safeJsonStringify,
  withTimeout,
  type CancellationToken,
} from '@valdevra/utilities';
import { AgentRegistry, type AgentLifecycleState } from './agents.ts';
import type { ContextManager } from './context.ts';
import type { ScopedMemoryStore } from './memory-artifacts.ts';
import {
  AiRegistry,
  ModelRouter,
  type AiCompletionMessage,
  type AiCompletionRequest,
  type AiCompletionResponse,
  type AiProvider,
  type AiToolCall,
  type AiToolSpec,
  type AiUsageMetrics,
} from './providers.ts';
import { AgentSessionManager, type AgentEvent } from './sessions.ts';
import { ApprovalManager, type ApprovalRequest } from './tools-extended.ts';
import type {
  AgentDefinition,
  TaskDelegation,
  ToolApprovalCallback,
  ToolBroker,
} from './valdevra-core.ts';

export interface AgentCallbackHooks {
  beforeInput?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly objective: string;
  }): Promise<{ readonly objective?: string; readonly shortCircuitOutput?: string } | void> | { readonly objective?: string; readonly shortCircuitOutput?: string } | void;
  onAgentStart?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly objective: string;
  }): Promise<void> | void;
  onAgentComplete?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly result: AgentRunResult;
  }): Promise<void> | void;
  onAgentError?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly error: unknown;
  }): Promise<void> | void;
  beforeModel?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly request: AiCompletionRequest;
  }): Promise<{ readonly request?: AiCompletionRequest; readonly shortCircuitResponse?: AiCompletionResponse } | void> | { readonly request?: AiCompletionRequest; readonly shortCircuitResponse?: AiCompletionResponse } | void;
  afterModel?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly request: AiCompletionRequest;
    readonly response: AiCompletionResponse;
    readonly provider: AiProvider;
  }): Promise<{ readonly response?: AiCompletionResponse } | void> | { readonly response?: AiCompletionResponse } | void;
  beforeTool?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly toolCall: AiToolCall;
  }): Promise<{ readonly args?: Readonly<Record<string, unknown>>; readonly shortCircuitResult?: unknown } | void> | { readonly args?: Readonly<Record<string, unknown>>; readonly shortCircuitResult?: unknown } | void;
  afterTool?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly toolCall: AiToolCall;
    readonly result: unknown;
    readonly ok: boolean;
    readonly durationMs: number;
  }): Promise<void> | void;
  onEvent?(event: AgentEvent): Promise<void> | void;
  beforeFinalResponse?(context: {
    readonly agent: AgentDefinition;
    readonly projectId: string;
    readonly sessionId: string;
    readonly output: string;
  }): Promise<{ readonly output?: string } | void> | { readonly output?: string } | void;
}

export interface AgentPlugin extends AgentCallbackHooks {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
}

export interface ModelRequestProcessor {
  readonly name: string;
  process(
    request: AiCompletionRequest,
    context: { readonly agent: AgentDefinition; readonly sessionId: string; readonly projectId: string },
  ): Promise<AiCompletionRequest> | AiCompletionRequest;
}

export interface ModelResponseProcessor {
  readonly name: string;
  process(
    response: AiCompletionResponse,
    context: { readonly agent: AgentDefinition; readonly sessionId: string; readonly projectId: string },
  ): Promise<AiCompletionResponse> | AiCompletionResponse;
}

export type AgentRunStatus = 'completed' | 'waiting_approval' | 'paused' | 'failed' | 'cancelled';

export interface AgentRunOptions {
  readonly agentId: string;
  readonly projectId: string;
  readonly objective: string;
  readonly principal: SecurityPrincipal;
  readonly sessionId?: string;
  readonly userId?: string;
  readonly initialState?: Readonly<Record<string, unknown>>;
  readonly correlationId?: string;
  readonly delegationDepth?: number;
  readonly responseFormat?: 'text' | 'json';
  readonly approve?: ToolApprovalCallback;
  readonly hooks?: AgentCallbackHooks;
  readonly token?: CancellationToken;
  readonly timeoutMs?: number;
  readonly maxSteps?: number;
  readonly maxToolCalls?: number;
}

export interface AgentRunResult {
  readonly runId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly status: AgentRunStatus;
  readonly output: string;
  readonly data?: unknown;
  readonly statePatch?: Readonly<Record<string, unknown>>;
  readonly nextAgentId?: string | 'done';
  readonly stepsExecuted: number;
  readonly toolCallsExecuted: number;
  readonly usage: AiUsageMetrics;
  readonly durationMs: number;
  readonly providerId?: string;
  readonly model?: string;
  readonly usedTestStub?: boolean;
  readonly pendingApproval?: ApprovalRequest;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly events: readonly AgentEvent[];
}

export interface AgentResumeOptions {
  readonly approvalId: string;
  readonly principal: SecurityPrincipal;
  readonly token?: CancellationToken;
  readonly hooks?: AgentCallbackHooks;
  readonly approve?: ToolApprovalCallback;
}

export type AgentStreamEvent =
  | { readonly type: 'started'; readonly runId: string; readonly sessionId: string; readonly agentId: string }
  | { readonly type: 'delta'; readonly delta: string; readonly agentId: string; readonly sessionId: string }
  | { readonly type: 'tool_call'; readonly toolName: string; readonly toolCallId: string; readonly agentId: string }
  | { readonly type: 'tool_result'; readonly toolName: string; readonly toolCallId: string; readonly ok: boolean }
  | { readonly type: 'approval_requested'; readonly approval: ApprovalRequest }
  | { readonly type: 'event'; readonly event: AgentEvent }
  | { readonly type: 'completed'; readonly result: AgentRunResult }
  | { readonly type: 'failed'; readonly result: AgentRunResult }
  | { readonly type: 'cancelled'; readonly result: AgentRunResult };

export interface ParallelBranchConflict {
  readonly key: string;
  readonly values: readonly { readonly agentId: string; readonly value: unknown }[];
}

export interface ParallelBranchOutcome {
  readonly agentId: string;
  readonly result: AgentRunResult;
}

export interface MultiAgentRunResult {
  readonly mode: 'sequential' | 'parallel' | 'loop' | 'dynamic' | 'custom';
  readonly status: 'completed' | 'failed' | 'cancelled' | 'waiting_approval';
  readonly output: string;
  readonly iterations: number;
  readonly results: readonly AgentRunResult[];
  readonly mergedState: Readonly<Record<string, unknown>>;
  readonly conflicts: readonly ParallelBranchConflict[];
  readonly durationMs: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

interface PendingContinuation {
  readonly approvalId: string;
  readonly runId: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly toolCall: AiToolCall;
  readonly remainingToolCalls: readonly AiToolCall[];
  readonly stepsExecuted: number;
  readonly toolCallsExecuted: number;
  readonly usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  readonly responseFormat?: 'text' | 'json';
  readonly correlationId: string;
  readonly maxSteps: number;
  readonly maxToolCalls: number;
  readonly delegationDepth: number;
}

function emptyUsage(): AiUsageMetrics {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

function addUsage(
  acc: { promptTokens: number; completionTokens: number; totalTokens: number },
  delta: AiUsageMetrics,
): void {
  acc.promptTokens += delta.promptTokens;
  acc.completionTokens += delta.completionTokens;
  acc.totalTokens += delta.totalTokens;
}

function scopePrincipalToProject(principal: SecurityPrincipal, projectId: string): SecurityPrincipal {
  if (
    principal.projectScopes &&
    !principal.projectScopes.includes('*') &&
    !principal.projectScopes.includes(projectId)
  ) {
    throw new AuthorizationError(
      `Principal "${principal.id}" lacks project scope "${projectId}".`,
      { principalId: principal.id, projectId },
    );
  }
  return deepFreeze({
    id: principal.id,
    kind: principal.kind,
    roles: [...principal.roles],
    ...(principal.explicitPermissions ? { explicitPermissions: [...principal.explicitPermissions] } : {}),
    projectScopes: [projectId],
  });
}

function serializeToolOutput(value: unknown): string {
  if (typeof value === 'string') return value;
  const serialized = safeJsonStringify(value, { redactSensitiveKeys: true });
  return serialized.ok ? serialized.value : String(value);
}

/**
 * Core autonomous agent runtime supporting single-agent loops, custom handlers,
 * tool-call execution with RBAC & approval pause/resume, plugins/callbacks,
 * model request/response processors, delegation, transfer, streaming, and
 * multi-agent orchestration (sequential, parallel, loop, dynamic, custom).
 */
export class AgentRuntime {
  public readonly registry: AgentRegistry;
  public readonly ai: AiRegistry;
  public readonly tools: ToolBroker;
  public readonly sessions: AgentSessionManager;
  public readonly approvals: ApprovalManager;
  public readonly modelRouter: ModelRouter;
  public readonly memory: ScopedMemoryStore | undefined;
  public readonly context: ContextManager | undefined;
  private readonly plugins: AgentPlugin[] = [];
  private readonly requestProcessors: ModelRequestProcessor[] = [];
  private readonly responseProcessors: ModelResponseProcessor[] = [];
  private readonly pendingContinuations = new Map<string, PendingContinuation>();
  private readonly maxPendingContinuations = 500;
  private readonly activeRuns = new Map<string, number>();
  private readonly onEventListener: ((event: AgentEvent) => void) | undefined;

  constructor(options: {
    readonly registry: AgentRegistry;
    readonly ai: AiRegistry;
    readonly tools: ToolBroker;
    readonly sessions?: AgentSessionManager;
    readonly approvals?: ApprovalManager;
    readonly modelRouter?: ModelRouter;
    readonly memory?: ScopedMemoryStore;
    readonly context?: ContextManager;
    readonly plugins?: readonly AgentPlugin[];
    readonly modelRequestProcessors?: readonly ModelRequestProcessor[];
    readonly modelResponseProcessors?: readonly ModelResponseProcessor[];
    readonly onEvent?: (event: AgentEvent) => void;
  }) {
    this.registry = options.registry;
    this.ai = options.ai;
    this.tools = options.tools;
    this.sessions = options.sessions ?? new AgentSessionManager();
    this.approvals = options.approvals ?? new ApprovalManager();
    this.modelRouter = options.modelRouter ?? new ModelRouter(options.ai);
    this.memory = options.memory;
    this.context = options.context;
    this.onEventListener = options.onEvent;
    if (options.plugins) this.plugins.push(...options.plugins);
    if (options.modelRequestProcessors) this.requestProcessors.push(...options.modelRequestProcessors);
    if (options.modelResponseProcessors) this.responseProcessors.push(...options.modelResponseProcessors);
  }

  public usePlugin(plugin: AgentPlugin): void {
    this.plugins.push(plugin);
  }

  public removePlugin(pluginId: string): boolean {
    const idx = this.plugins.findIndex((p) => p.id === pluginId);
    if (idx === -1) return false;
    this.plugins.splice(idx, 1);
    return true;
  }

  public addRequestProcessor(processor: ModelRequestProcessor): void {
    this.requestProcessors.push(processor);
  }

  public addResponseProcessor(processor: ModelResponseProcessor): void {
    this.responseProcessors.push(processor);
  }

  public async run(options: AgentRunOptions): Promise<AgentRunResult> {
    return this.executeInternal(options, undefined);
  }

  public async *streamRun(options: AgentRunOptions): AsyncIterable<AgentStreamEvent> {
    const queue: AgentStreamEvent[] = [];
    let wake: (() => void) | undefined;
    let finished = false;

    const push = (ev: AgentStreamEvent): void => {
      queue.push(ev);
      if (wake) {
        const fn = wake;
        wake = undefined;
        fn();
      }
    };

    const runPromise = this.executeInternal(options, push)
      .then((result) => {
        if (result.status === 'completed') push({ type: 'completed', result });
        else if (result.status === 'cancelled') push({ type: 'cancelled', result });
        else if (result.status === 'failed') push({ type: 'failed', result });
      })
      .finally(() => {
        finished = true;
        if (wake) {
          const fn = wake;
          wake = undefined;
          fn();
        }
      });

    while (!finished || queue.length > 0) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      const next = queue.shift()!;
      yield next;
    }

    await runPromise;
  }

  public async resume(options: AgentResumeOptions): Promise<AgentRunResult> {
    const continuation = this.pendingContinuations.get(options.approvalId);
    if (!continuation) {
      throw new OperationalError(
        `No paused agent continuation found for approval "${options.approvalId}".`,
        { code: 'AGENT_CONTINUATION_NOT_FOUND' },
      );
    }
    const scopedPrincipal = scopePrincipalToProject(options.principal, continuation.projectId);
    const approval = this.approvals.get(options.approvalId);
    if (!approval) {
      throw new OperationalError(`Approval "${options.approvalId}" no longer exists.`, {
        code: 'APPROVAL_NOT_FOUND',
      });
    }
    if (approval.status === 'pending') {
      throw new OperationalError(
        `Approval "${options.approvalId}" is still pending. Decide it before resuming.`,
        { code: 'APPROVAL_STILL_PENDING' },
      );
    }

    const agent = this.requireActiveAgent(continuation.agentId);
    this.pendingContinuations.delete(options.approvalId);

    const measured = await measureExecution(async () => {
      const hooks = this.collectHooks(options.hooks);
      const emitted: AgentEvent[] = [];
      const emit = async (
        type: AgentEvent['type'],
        payload?: Readonly<Record<string, unknown>>,
      ): Promise<void> => {
        const ev = this.sessions.appendEvent(continuation.sessionId, {
          type,
          agentId: agent.id,
          correlationId: continuation.correlationId,
          ...(payload ? { payload } : {}),
        });
        emitted.push(ev);
        await this.dispatchEvent(ev, hooks);
      };

      this.beginAgentRun(agent.id);
      this.sessions.setStatus(continuation.sessionId, 'active');
      await emit('approval_resolved', {
        approvalId: approval.id,
        status: approval.status,
        action: approval.action,
        ...(approval.decidedBy ? { decidedBy: approval.decidedBy } : {}),
      });
      await emit('agent_resumed', { approvalId: approval.id });

      const usage = { ...continuation.usage };
      let toolCallsExecuted = continuation.toolCallsExecuted;

      try {
        if (approval.status !== 'approved') {
          const message = `Tool "${continuation.toolCall.name}" was ${approval.status}${approval.decisionNote ? `: ${approval.decisionNote}` : ''}.`;
          this.sessions.appendMessage(continuation.sessionId, {
            role: 'tool',
            name: continuation.toolCall.name,
            toolCallId: continuation.toolCall.id,
            content: JSON.stringify({ error: message, approvalStatus: approval.status }),
          });
          this.sessions.setStatus(continuation.sessionId, 'cancelled');
          this.endAgentRun(agent.id, 'cancelled');
          await emit('agent_cancelled', { reason: message });
          return {
            runId: continuation.runId,
            agentId: agent.id,
            sessionId: continuation.sessionId,
            projectId: continuation.projectId,
            status: 'cancelled' as const,
            output: message,
            stepsExecuted: continuation.stepsExecuted,
            toolCallsExecuted,
            usage,
            errorCode: 'TOOL_APPROVAL_DENIED',
            errorMessage: message,
            events: emitted,
          };
        }

        const toolExec = await measureExecution(() =>
          this.tools.invoke({
            toolName: continuation.toolCall.name,
            projectId: continuation.projectId,
            principal: scopedPrincipal,
            args: continuation.toolCall.arguments,
            sessionId: continuation.sessionId,
            agentId: agent.id,
            approve: () => true,
            ...(options.token ? { token: options.token } : {}),
          }),
        );
        options.token?.throwIfCancelled();
        toolCallsExecuted += 1;
        this.sessions.appendMessage(continuation.sessionId, {
          role: 'tool',
          name: continuation.toolCall.name,
          toolCallId: continuation.toolCall.id,
          content: serializeToolOutput(toolExec.result),
        });
        await emit('tool_result', {
          toolName: continuation.toolCall.name,
          toolCallId: continuation.toolCall.id,
          ok: true,
          durationMs: toolExec.durationMs,
        });
        for (const h of hooks) {
          await h.afterTool?.({
            agent,
            projectId: continuation.projectId,
            sessionId: continuation.sessionId,
            toolCall: continuation.toolCall,
            result: toolExec.result,
            ok: true,
            durationMs: toolExec.durationMs,
          });
        }

        return await this.runModelLoop({
          runId: continuation.runId,
          agent,
          sessionId: continuation.sessionId,
          projectId: continuation.projectId,
          principal: scopedPrincipal,
          correlationId: continuation.correlationId,
          hooks,
          emitted,
          emit,
          usage,
          stepsExecuted: continuation.stepsExecuted,
          toolCallsExecuted,
          maxSteps: continuation.maxSteps,
          maxToolCalls: continuation.maxToolCalls,
          delegationDepth: continuation.delegationDepth,
          pendingToolCalls: [...continuation.remainingToolCalls],
          ...(continuation.responseFormat ? { responseFormat: continuation.responseFormat } : {}),
          ...(options.approve ? { approve: options.approve } : {}),
          ...(options.token ? { token: options.token } : {}),
          stream: undefined,
        });
      } catch (error) {
        const normalized = normalizeError(error, 'AGENT_RESUME_FAILED');
        const isCancelled = options.token?.isCancelled ?? false;
        const status = isCancelled ? ('cancelled' as const) : ('failed' as const);
        this.sessions.setStatus(continuation.sessionId, status);
        this.endAgentRun(agent.id, status, normalized.message);
        await emit(isCancelled ? 'agent_cancelled' : 'agent_failed', {
          code: normalized.code,
          message: normalized.message,
        });
        return {
          runId: continuation.runId,
          agentId: agent.id,
          sessionId: continuation.sessionId,
          projectId: continuation.projectId,
          status,
          output: '',
          stepsExecuted: continuation.stepsExecuted,
          toolCallsExecuted,
          usage,
          errorCode: normalized.code,
          errorMessage: normalized.message,
          events: emitted,
        };
      }
    });

    return { ...measured.result, durationMs: measured.durationMs };
  }

  public async delegateTask(options: {
    readonly fromAgentId: string;
    readonly toAgentId: string;
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly parentSessionId?: string;
    readonly input?: Readonly<Record<string, unknown>>;
    readonly delegationDepth?: number;
    readonly maxDelegationDepth?: number;
    readonly token?: CancellationToken;
  }): Promise<{ readonly delegation: TaskDelegation; readonly result: AgentRunResult }> {
    const scopedPrincipal = scopePrincipalToProject(options.principal, options.projectId);
    const depth = (options.delegationDepth ?? 0) + 1;
    const fromAgent = this.registry.get(options.fromAgentId);
    const maxDepth =
      options.maxDelegationDepth ?? fromAgent?.limits?.maxDelegationDepth ?? 3;
    if (depth > maxDepth) {
      throw new OperationalError(
        `Delegation depth limit (${maxDepth}) exceeded when delegating from "${options.fromAgentId}" to "${options.toAgentId}".`,
        { code: 'AGENT_DELEGATION_DEPTH_EXCEEDED' },
      );
    }

    const delegationId = createId('dlg');
    const createdAt = createTimestamp();
    if (
      options.parentSessionId &&
      this.sessions.get(options.parentSessionId, { projectId: options.projectId })
    ) {
      this.sessions.appendEvent(
        options.parentSessionId,
        {
          type: 'delegation',
          agentId: options.fromAgentId,
          payload: { delegationId, toAgentId: options.toAgentId, objective: options.objective, depth },
        },
        { projectId: options.projectId },
      );
    }

    const result = await this.run({
      agentId: options.toAgentId,
      projectId: options.projectId,
      objective: options.objective,
      principal: scopedPrincipal,
      ...(options.input ? { initialState: options.input } : {}),
      delegationDepth: depth,
      ...(options.token ? { token: options.token } : {}),
    });

    const delegation: TaskDelegation = {
      id: delegationId,
      fromAgentId: options.fromAgentId,
      toAgentId: options.toAgentId,
      projectId: options.projectId,
      objective: options.objective,
      ...(options.input ? { input: deepClone(options.input) } : {}),
      status: result.status === 'completed' ? 'completed' : 'failed',
      createdAt,
    };
    return { delegation, result };
  }

  public async transferControl(options: {
    readonly fromAgentId: string;
    readonly toAgentId: string;
    readonly sessionId: string;
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly token?: CancellationToken;
  }): Promise<AgentRunResult> {
    const scopedPrincipal = scopePrincipalToProject(options.principal, options.projectId);
    this.sessions.appendEvent(
      options.sessionId,
      {
        type: 'transfer',
        agentId: options.fromAgentId,
        payload: { fromAgentId: options.fromAgentId, toAgentId: options.toAgentId },
      },
      { projectId: options.projectId },
    );
    return this.run({
      agentId: options.toAgentId,
      projectId: options.projectId,
      sessionId: options.sessionId,
      objective: options.objective,
      principal: scopedPrincipal,
      ...(options.token ? { token: options.token } : {}),
    });
  }

  public async runSequential(options: {
    readonly agentIds: readonly string[];
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly initialState?: Readonly<Record<string, unknown>>;
    readonly token?: CancellationToken;
    readonly approve?: ToolApprovalCallback;
  }): Promise<MultiAgentRunResult> {
    const measured = await measureExecution(async () => {
      const results: AgentRunResult[] = [];
      let state: Record<string, unknown> = options.initialState ? deepMerge({}, options.initialState) : {};
      let currentObjective = options.objective;

      for (const agentId of options.agentIds) {
        if (options.token?.isCancelled) {
          return {
            status: 'cancelled' as const,
            output: results.at(-1)?.output ?? '',
            results,
            mergedState: state,
            errorCode: 'RUN_CANCELLED',
            errorMessage: options.token.reason ?? 'Sequential run cancelled.',
          };
        }
        const res = await this.run({
          agentId,
          projectId: options.projectId,
          objective: currentObjective,
          principal: options.principal,
          initialState: state,
          ...(options.token ? { token: options.token } : {}),
          ...(options.approve ? { approve: options.approve } : {}),
        });
        results.push(res);
        if (res.statePatch) {
          state = deepMerge(state, res.statePatch);
        }
        if (res.status !== 'completed') {
          return {
            status: res.status === 'waiting_approval' ? ('waiting_approval' as const) : res.status === 'cancelled' ? ('cancelled' as const) : ('failed' as const),
            output: res.output,
            results,
            mergedState: state,
            ...(res.errorCode ? { errorCode: res.errorCode } : {}),
            ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
          };
        }
        currentObjective = res.output || currentObjective;
      }

      return {
        status: 'completed' as const,
        output: results.at(-1)?.output ?? '',
        results,
        mergedState: state,
      };
    });

    return {
      mode: 'sequential',
      ...measured.result,
      iterations: measured.result.results.length,
      conflicts: [],
      durationMs: measured.durationMs,
    };
  }

  public async runParallel(options: {
    readonly agentIds: readonly string[];
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly concurrency?: number;
    readonly initialState?: Readonly<Record<string, unknown>>;
    readonly token?: CancellationToken;
    readonly approve?: ToolApprovalCallback;
  }): Promise<MultiAgentRunResult> {
    const measured = await measureExecution(async () => {
      const baseState: Record<string, unknown> = options.initialState
        ? deepMerge({}, options.initialState)
        : {};
      const concurrency = Math.max(1, options.concurrency ?? options.agentIds.length);
      const results = await runWithConcurrency(options.agentIds, concurrency, async (agentId) =>
        this.run({
          agentId,
          projectId: options.projectId,
          objective: options.objective,
          principal: options.principal,
          initialState: deepClone(baseState),
          ...(options.token ? { token: options.token } : {}),
          ...(options.approve ? { approve: options.approve } : {}),
        }),
      );

      const writes = new Map<string, Array<{ readonly agentId: string; readonly value: unknown; readonly serialized: string }>>();
      let mergedState = deepClone(baseState);
      for (const res of results) {
        if (!res.statePatch) continue;
        for (const [key, value] of Object.entries(res.statePatch)) {
          const ser = serializeToolOutput(value);
          const list = writes.get(key) ?? [];
          list.push({ agentId: res.agentId, value, serialized: ser });
          writes.set(key, list);
        }
        mergedState = deepMerge(mergedState, res.statePatch);
      }

      const conflicts: ParallelBranchConflict[] = [];
      for (const [key, entries] of writes.entries()) {
        const distinct = new Set(entries.map((e) => e.serialized));
        if (distinct.size > 1) {
          conflicts.push({
            key,
            values: entries.map(({ agentId, value }) => ({ agentId, value: deepClone(value) })),
          });
        }
      }

      const anyFailed = results.some((r) => r.status === 'failed');
      const anyCancelled = results.some((r) => r.status === 'cancelled');
      const anyWaiting = results.some((r) => r.status === 'waiting_approval');
      const status = anyFailed
        ? ('failed' as const)
        : anyCancelled
          ? ('cancelled' as const)
          : anyWaiting
            ? ('waiting_approval' as const)
            : ('completed' as const);

      return {
        status,
        output: results.map((r) => `[${r.agentId}] ${r.output || r.errorMessage || r.status}`).join('\n'),
        results,
        mergedState,
        conflicts,
        ...(anyFailed ? { errorCode: 'PARALLEL_BRANCH_FAILED', errorMessage: 'One or more parallel agent branches failed.' } : {}),
      };
    });

    return {
      mode: 'parallel',
      ...measured.result,
      iterations: 1,
      durationMs: measured.durationMs,
    };
  }

  public async runLoop(options: {
    readonly agentId: string;
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly maxIterations: number;
    readonly shouldStop: (result: AgentRunResult, iteration: number, state: Readonly<Record<string, unknown>>) => boolean;
    readonly nextObjective?: (result: AgentRunResult, iteration: number) => string;
    readonly initialState?: Readonly<Record<string, unknown>>;
    readonly token?: CancellationToken;
  }): Promise<MultiAgentRunResult> {
    const measured = await measureExecution(async () => {
      const limit = Math.max(1, Math.floor(options.maxIterations));
      const results: AgentRunResult[] = [];
      let state: Record<string, unknown> = options.initialState ? deepMerge({}, options.initialState) : {};
      let currentObjective = options.objective;

      for (let iteration = 1; iteration <= limit; iteration++) {
        if (options.token?.isCancelled) {
          return {
            status: 'cancelled' as const,
            output: results.at(-1)?.output ?? '',
            iterations: iteration - 1,
            results,
            mergedState: state,
            errorCode: 'RUN_CANCELLED',
            errorMessage: options.token.reason ?? 'Loop cancelled.',
          };
        }
        const res = await this.run({
          agentId: options.agentId,
          projectId: options.projectId,
          objective: currentObjective,
          principal: options.principal,
          initialState: { ...state, iteration },
          ...(options.token ? { token: options.token } : {}),
        });
        results.push(res);
        if (res.statePatch) state = deepMerge(state, res.statePatch);
        if (res.status !== 'completed') {
          return {
            status:
              res.status === 'waiting_approval'
                ? ('waiting_approval' as const)
                : res.status === 'cancelled'
                  ? ('cancelled' as const)
                  : ('failed' as const),
            output: res.output,
            iterations: iteration,
            results,
            mergedState: state,
            ...(res.errorCode ? { errorCode: res.errorCode } : {}),
            ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
          };
        }
        if (options.shouldStop(res, iteration, state)) {
          return {
            status: 'completed' as const,
            output: res.output,
            iterations: iteration,
            results,
            mergedState: state,
          };
        }
        currentObjective = options.nextObjective ? options.nextObjective(res, iteration) : res.output || currentObjective;
      }

      return {
        status: 'failed' as const,
        output: results.at(-1)?.output ?? '',
        iterations: limit,
        results,
        mergedState: state,
        errorCode: 'LOOP_MAX_ITERATIONS_REACHED',
        errorMessage: `Loop agent "${options.agentId}" reached maxIterations (${limit}) without satisfying shouldStop.`,
      };
    });

    return {
      mode: 'loop',
      ...measured.result,
      conflicts: [],
      durationMs: measured.durationMs,
    };
  }

  public async runDynamic(options: {
    readonly coordinatorAgentId: string;
    readonly workerAgentIds: readonly string[];
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly maxSteps?: number;
    readonly allowRepeat?: boolean;
    readonly initialState?: Readonly<Record<string, unknown>>;
    readonly token?: CancellationToken;
  }): Promise<MultiAgentRunResult> {
    const measured = await measureExecution(async () => {
      const allowedWorkers = new Set(options.workerAgentIds);
      const maxSteps = Math.max(1, options.maxSteps ?? 6);
      const results: AgentRunResult[] = [];
      let state: Record<string, unknown> = options.initialState ? deepMerge({}, options.initialState) : {};
      const visited = new Set<string>();
      let consecutiveSame = 0;
      let lastWorker: string | undefined;

      for (let step = 1; step <= maxSteps; step++) {
        if (options.token?.isCancelled) {
          return {
            status: 'cancelled' as const,
            output: results.at(-1)?.output ?? '',
            iterations: step - 1,
            results,
            mergedState: state,
            errorCode: 'RUN_CANCELLED',
            errorMessage: options.token.reason ?? 'Dynamic run cancelled.',
          };
        }
        const decision = await this.run({
          agentId: options.coordinatorAgentId,
          projectId: options.projectId,
          objective: options.objective,
          principal: options.principal,
          initialState: { ...state, step, visitedWorkers: [...visited] },
          ...(options.token ? { token: options.token } : {}),
        });
        results.push(decision);
        if (decision.statePatch) state = deepMerge(state, decision.statePatch);
        if (decision.status !== 'completed') {
          return {
            status:
              decision.status === 'waiting_approval'
                ? ('waiting_approval' as const)
                : decision.status === 'cancelled'
                  ? ('cancelled' as const)
                  : ('failed' as const),
            output: decision.output,
            iterations: step,
            results,
            mergedState: state,
            ...(decision.errorCode ? { errorCode: decision.errorCode } : {}),
            ...(decision.errorMessage ? { errorMessage: decision.errorMessage } : {}),
          };
        }

        let nextId: string | undefined = decision.nextAgentId;
        if (!nextId) {
          const parsed = safeJsonParse<Record<string, unknown>>(decision.output);
          if (parsed.ok && typeof parsed.value['nextAgentId'] === 'string') {
            nextId = parsed.value['nextAgentId'];
          }
        }
        if (!nextId || nextId === 'done') {
          return {
            status: 'completed' as const,
            output: decision.output,
            iterations: step,
            results,
            mergedState: state,
          };
        }
        if (!allowedWorkers.has(nextId)) {
          return {
            status: 'failed' as const,
            output: decision.output,
            iterations: step,
            results,
            mergedState: state,
            errorCode: 'AGENT_ROUTE_UNKNOWN',
            errorMessage: `Coordinator routed to unknown or disallowed worker "${nextId}".`,
          };
        }
        if (options.allowRepeat === false && visited.has(nextId)) {
          return {
            status: 'failed' as const,
            output: decision.output,
            iterations: step,
            results,
            mergedState: state,
            errorCode: 'AGENT_ROUTING_CYCLE',
            errorMessage: `Coordinator attempted to repeat worker "${nextId}" when allowRepeat is false.`,
          };
        }
        consecutiveSame = nextId === lastWorker ? consecutiveSame + 1 : 1;
        lastWorker = nextId;
        if (consecutiveSame >= 3) {
          return {
            status: 'failed' as const,
            output: decision.output,
            iterations: step,
            results,
            mergedState: state,
            errorCode: 'AGENT_ROUTING_CYCLE',
            errorMessage: `Coordinator routed to worker "${nextId}" 3 consecutive times without terminating.`,
          };
        }
        visited.add(nextId);

        const workerRes = await this.run({
          agentId: nextId,
          projectId: options.projectId,
          objective: decision.output || options.objective,
          principal: options.principal,
          initialState: state,
          ...(options.token ? { token: options.token } : {}),
        });
        results.push(workerRes);
        if (workerRes.statePatch) state = deepMerge(state, workerRes.statePatch);
        if (workerRes.status !== 'completed') {
          return {
            status:
              workerRes.status === 'waiting_approval'
                ? ('waiting_approval' as const)
                : workerRes.status === 'cancelled'
                  ? ('cancelled' as const)
                  : ('failed' as const),
            output: workerRes.output,
            iterations: step,
            results,
            mergedState: state,
            ...(workerRes.errorCode ? { errorCode: workerRes.errorCode } : {}),
            ...(workerRes.errorMessage ? { errorMessage: workerRes.errorMessage } : {}),
          };
        }
      }

      return {
        status: 'failed' as const,
        output: results.at(-1)?.output ?? '',
        iterations: maxSteps,
        results,
        mergedState: state,
        errorCode: 'AGENT_ROUTING_LIMIT',
        errorMessage: `Dynamic orchestration reached maxSteps (${maxSteps}) without finishing.`,
      };
    });

    return {
      mode: 'dynamic',
      ...measured.result,
      conflicts: [],
      durationMs: measured.durationMs,
    };
  }

  public async runCustom(
    orchestrator: (runtime: AgentRuntime) => Promise<{
      readonly status: MultiAgentRunResult['status'];
      readonly output: string;
      readonly results?: readonly AgentRunResult[];
      readonly mergedState?: Readonly<Record<string, unknown>>;
    }>,
  ): Promise<MultiAgentRunResult> {
    const measured = await measureExecution(() => orchestrator(this));
    return {
      mode: 'custom',
      status: measured.result.status,
      output: measured.result.output,
      iterations: 1,
      results: measured.result.results ?? [],
      mergedState: measured.result.mergedState ?? {},
      conflicts: [],
      durationMs: measured.durationMs,
    };
  }

  private async executeInternal(
    options: AgentRunOptions,
    stream: ((ev: AgentStreamEvent) => void) | undefined,
  ): Promise<AgentRunResult> {
    const agent = this.requireActiveAgent(options.agentId);
    const scopedPrincipal = scopePrincipalToProject(options.principal, options.projectId);
    const timeoutMs = options.timeoutMs ?? agent.limits?.timeoutMs;
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new ValidationError('Agent run timeoutMs must be a positive finite number.', {
        code: 'AGENT_TIMEOUT_INVALID',
      });
    }
    const runId = createId('run');
    const correlationId = options.correlationId ?? createId('cor');
    const hooks = this.collectHooks(options.hooks);
    const emitted: AgentEvent[] = [];

    const session = options.sessionId
      ? this.sessions.get(options.sessionId, {
          projectId: options.projectId,
          ...(options.userId ? { userId: options.userId } : {}),
        }) ??
        this.sessions.create({
          sessionId: options.sessionId,
          agentId: agent.id,
          projectId: options.projectId,
          ...(options.userId ? { userId: options.userId } : {}),
          ...(options.initialState ? { initialState: options.initialState } : {}),
        })
      : this.sessions.create({
          agentId: agent.id,
          projectId: options.projectId,
          ...(options.userId ? { userId: options.userId } : {}),
          ...(options.initialState ? { initialState: options.initialState } : {}),
        });

    if (options.sessionId && options.initialState) {
      this.sessions.mergeState(session.sessionId, 'session', options.initialState);
    }

    const effectiveToken = timeoutMs !== undefined ? createCancellationToken() : options.token;
    const detachExternalCancel =
      timeoutMs !== undefined && options.token
        ? options.token.onCancel((reason) => effectiveToken?.cancel(reason))
        : undefined;
    if (timeoutMs !== undefined && options.token?.isCancelled && !effectiveToken?.isCancelled) {
      effectiveToken?.cancel(options.token.reason);
    }
    let timedOut = false;
    const safeStream = stream
      ? (ev: AgentStreamEvent) => {
          if (!timedOut) stream(ev);
        }
      : undefined;

    const emit = async (
      type: AgentEvent['type'],
      payload?: Readonly<Record<string, unknown>>,
    ): Promise<void> => {
      if (timedOut) return;
      const ev = this.sessions.appendEvent(session.sessionId, {
        type,
        agentId: agent.id,
        correlationId,
        ...(payload ? { payload } : {}),
      });
      emitted.push(ev);
      await this.dispatchEvent(ev, hooks);
      safeStream?.({ type: 'event', event: ev });
    };

    const runCore = async (): Promise<Omit<AgentRunResult, 'durationMs'>> => {
      this.beginAgentRun(agent.id);
      this.registry.incrementRunCount(agent.id);
      this.sessions.setStatus(session.sessionId, 'active');
      safeStream?.({ type: 'started', runId, sessionId: session.sessionId, agentId: agent.id });

      let objective = options.objective;
      await emit('agent_started', { runId, objective });

      try {
        effectiveToken?.throwIfCancelled();

        for (const h of hooks) {
          const pre = await h.beforeInput?.({
            agent,
            projectId: options.projectId,
            sessionId: session.sessionId,
            objective,
          });
          if (pre?.objective !== undefined) objective = pre.objective;
          if (pre?.shortCircuitOutput !== undefined) {
            const finalOut = await this.runBeforeFinalResponse(
              hooks,
              agent,
              options.projectId,
              session.sessionId,
              pre.shortCircuitOutput,
            );
            effectiveToken?.throwIfCancelled();
            this.sessions.setStatus(session.sessionId, 'completed');
            this.endAgentRun(agent.id, 'completed');
            await emit('agent_completed', { runId, shortCircuited: true });
            return {
              runId,
              agentId: agent.id,
              sessionId: session.sessionId,
              projectId: options.projectId,
              status: 'completed',
              output: finalOut,
              stepsExecuted: 0,
              toolCallsExecuted: 0,
              usage: emptyUsage(),
              events: emitted,
            };
          }
        }

        for (const h of hooks) {
          await h.onAgentStart?.({
            agent,
            projectId: options.projectId,
            sessionId: session.sessionId,
            objective,
          });
        }

        this.sessions.appendMessage(session.sessionId, { role: 'user', content: objective });
        await emit('user_message', { content: objective });

        if (agent.handler) {
          const currentSession = this.sessions.get(session.sessionId)!;
          const mergedState = this.sessions.getMergedState(session.sessionId);
          const customOut = await agent.handler({
            objective,
            projectId: options.projectId,
            sessionId: session.sessionId,
            agentId: agent.id,
            state: mergedState,
            messages: currentSession.messages,
            principal: scopedPrincipal,
            ...(effectiveToken ? { token: effectiveToken } : {}),
          });
          effectiveToken?.throwIfCancelled();
          if (customOut.statePatch) {
            this.sessions.mergeState(session.sessionId, 'session', customOut.statePatch);
          }
          const finalOut = await this.runBeforeFinalResponse(
            hooks,
            agent,
            options.projectId,
            session.sessionId,
            customOut.output,
          );
          effectiveToken?.throwIfCancelled();
          if (finalOut) {
            safeStream?.({ type: 'delta', delta: finalOut, agentId: agent.id, sessionId: session.sessionId });
          }
          this.sessions.appendMessage(session.sessionId, { role: 'assistant', content: finalOut });
          await emit('assistant_message', { content: finalOut });
          this.sessions.setStatus(session.sessionId, 'completed');
          this.endAgentRun(agent.id, 'completed');
          await emit('agent_completed', { runId, stepsExecuted: 1 });
          const res: Omit<AgentRunResult, 'durationMs'> = {
            runId,
            agentId: agent.id,
            sessionId: session.sessionId,
            projectId: options.projectId,
            status: 'completed',
            output: finalOut,
            ...(customOut.data !== undefined ? { data: customOut.data } : {}),
            ...(customOut.statePatch !== undefined ? { statePatch: customOut.statePatch } : {}),
            ...(customOut.nextAgentId !== undefined ? { nextAgentId: customOut.nextAgentId } : {}),
            stepsExecuted: 1,
            toolCallsExecuted: 0,
            usage: emptyUsage(),
            events: emitted,
          };
          return res;
        }

        return await this.runModelLoop({
          runId,
          agent,
          sessionId: session.sessionId,
          projectId: options.projectId,
          principal: scopedPrincipal,
          correlationId,
          hooks,
          emitted,
          emit,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          stepsExecuted: 0,
          toolCallsExecuted: 0,
          maxSteps: Math.max(1, options.maxSteps ?? agent.limits?.maxSteps ?? 8),
          maxToolCalls: Math.max(0, options.maxToolCalls ?? agent.limits?.maxToolCalls ?? 12),
          delegationDepth: options.delegationDepth ?? 0,
          pendingToolCalls: [],
          ...(options.responseFormat ? { responseFormat: options.responseFormat } : {}),
          ...(options.approve ? { approve: options.approve } : {}),
          ...(effectiveToken ? { token: effectiveToken } : {}),
          stream: safeStream,
        });
      } catch (error) {
        if (timedOut) {
          return {
            runId,
            agentId: agent.id,
            sessionId: session.sessionId,
            projectId: options.projectId,
            status: 'failed',
            output: '',
            stepsExecuted: 0,
            toolCallsExecuted: 0,
            usage: emptyUsage(),
            errorCode: 'AGENT_TIMEOUT',
            errorMessage: `Agent "${agent.id}" timed out`,
            events: emitted,
          };
        }
        const normalized = normalizeError(error, 'AGENT_EXECUTION_FAILED');
        const cancelled = options.token?.isCancelled ?? false;
        const status = cancelled ? ('cancelled' as const) : ('failed' as const);
        this.sessions.setStatus(session.sessionId, status);
        this.endAgentRun(agent.id, status, normalized.message);
        await emit(cancelled ? 'agent_cancelled' : 'agent_failed', {
          code: normalized.code,
          message: normalized.message,
        });
        for (const h of hooks) {
          await h.onAgentError?.({
            agent,
            projectId: options.projectId,
            sessionId: session.sessionId,
            error: normalized,
          });
        }
        return {
          runId,
          agentId: agent.id,
          sessionId: session.sessionId,
          projectId: options.projectId,
          status,
          output: '',
          stepsExecuted: 0,
          toolCallsExecuted: 0,
          usage: emptyUsage(),
          errorCode: normalized.code,
          errorMessage: normalized.message,
          events: emitted,
        };
      }
    };

    const measured = await measureExecution(async () => {
      try {
        if (timeoutMs !== undefined) {
          const corePromise = runCore();
          corePromise.catch(() => undefined);
          try {
            return await withTimeout(corePromise, timeoutMs, `Agent "${agent.id}"`);
          } catch (error) {
            timedOut = true;
            effectiveToken?.cancel(`Agent "${agent.id}" timed out after ${timeoutMs}ms`);
            const normalized = normalizeError(error, 'AGENT_TIMEOUT');
            this.sessions.setStatus(session.sessionId, 'failed');
            this.endAgentRun(agent.id, 'failed', normalized.message);
            return {
              runId,
              agentId: agent.id,
              sessionId: session.sessionId,
              projectId: options.projectId,
              status: 'failed' as const,
              output: '',
              stepsExecuted: 0,
              toolCallsExecuted: 0,
              usage: emptyUsage(),
              errorCode: 'AGENT_TIMEOUT',
              errorMessage: normalized.message,
              events: emitted,
            };
          }
        }
        return await runCore();
      } finally {
        detachExternalCancel?.();
      }
    });

    const fullResult: AgentRunResult = { ...measured.result, durationMs: measured.durationMs };
    if (fullResult.status === 'completed') {
      for (const h of hooks) {
        await h.onAgentComplete?.({
          agent,
          projectId: options.projectId,
          sessionId: session.sessionId,
          result: fullResult,
        });
      }
    }
    return fullResult;
  }

  private async runModelLoop(ctx: {
    readonly runId: string;
    readonly agent: AgentDefinition;
    readonly sessionId: string;
    readonly projectId: string;
    readonly principal: SecurityPrincipal;
    readonly correlationId: string;
    readonly hooks: readonly AgentCallbackHooks[];
    readonly emitted: AgentEvent[];
    readonly emit: (type: AgentEvent['type'], payload?: Readonly<Record<string, unknown>>) => Promise<void>;
    readonly usage: { promptTokens: number; completionTokens: number; totalTokens: number };
    stepsExecuted: number;
    toolCallsExecuted: number;
    readonly maxSteps: number;
    readonly maxToolCalls: number;
    readonly delegationDepth: number;
    readonly pendingToolCalls: AiToolCall[];
    readonly responseFormat?: 'text' | 'json';
    readonly approve?: ToolApprovalCallback;
    readonly token?: CancellationToken;
    readonly stream: ((ev: AgentStreamEvent) => void) | undefined;
  }): Promise<Omit<AgentRunResult, 'durationMs'>> {
    const allowedToolSpecs = this.buildAllowedToolSpecs(ctx.agent);
    let lastProviderId: string | undefined;
    let lastModel: string | undefined;
    let usedTestStub: boolean | undefined;

    while (ctx.stepsExecuted < ctx.maxSteps) {
      ctx.token?.throwIfCancelled();

      // Drain any remaining queued tool calls from a prior resumed step before calling the model again.
      if (ctx.pendingToolCalls.length > 0) {
        const paused = await this.executeToolCalls(ctx, [...ctx.pendingToolCalls]);
        ctx.pendingToolCalls.length = 0;
        if (paused) return paused;
        continue;
      }

      ctx.stepsExecuted += 1;
      const selection = this.modelRouter.route({
        ...(ctx.agent.providerId ? { providerId: ctx.agent.providerId } : {}),
        ...(ctx.agent.model ? { model: ctx.agent.model } : {}),
        ...(allowedToolSpecs.length > 0 ? { requiresTools: true } : {}),
        ...(ctx.responseFormat === 'json' ? { requiresStructuredOutput: true } : {}),
        ...(ctx.stream ? { requiresStreaming: true } : {}),
        preferNonStub: true,
      });
      lastProviderId = selection.provider.id;
      lastModel = selection.model.id;
      usedTestStub = selection.provider.isTestStub;

      const sessionSnapshot = this.sessions.get(ctx.sessionId)!;
      const messages: AiCompletionMessage[] = [...sessionSnapshot.messages];
      let request: AiCompletionRequest = {
        model: selection.model.id,
        ...(ctx.agent.instructions ? { systemInstruction: ctx.agent.instructions } : {}),
        messages,
        ...(allowedToolSpecs.length > 0 ? { tools: allowedToolSpecs } : {}),
        ...(ctx.responseFormat ? { responseFormat: ctx.responseFormat } : {}),
        projectId: ctx.projectId,
        ...(ctx.token ? { token: ctx.token } : {}),
      };

      for (const proc of this.requestProcessors) {
        request = await proc.process(request, {
          agent: ctx.agent,
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
        });
      }

      let response: AiCompletionResponse | undefined;
      for (const h of ctx.hooks) {
        const hookRes = await h.beforeModel?.({
          agent: ctx.agent,
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          request,
        });
        if (hookRes?.request) request = hookRes.request;
        if (hookRes?.shortCircuitResponse) {
          response = hookRes.shortCircuitResponse;
          break;
        }
      }

      await ctx.emit('model_request', {
        providerId: selection.provider.id,
        model: request.model ?? selection.model.id,
        messageCount: request.messages.length,
        toolCount: request.tools?.length ?? 0,
        isTestStub: selection.provider.isTestStub,
      });

      if (!response) {
        try {
          if (ctx.stream && selection.model.supportsStreaming) {
            let content = '';
            let toolCalls: readonly AiToolCall[] | undefined;
            let usage: AiUsageMetrics = emptyUsage();
            for await (const chunk of selection.provider.streamComplete(request)) {
              ctx.token?.throwIfCancelled();
              if (chunk.delta) {
                content += chunk.delta;
                ctx.stream({
                  type: 'delta',
                  delta: chunk.delta,
                  agentId: ctx.agent.id,
                  sessionId: ctx.sessionId,
                });
              }
              if (chunk.toolCalls) toolCalls = chunk.toolCalls;
              if (chunk.usage) usage = chunk.usage;
            }
            response = {
              id: createId('ai'),
              providerId: selection.provider.id,
              model: request.model ?? selection.model.id,
              content,
              finishReason: toolCalls && toolCalls.length > 0 ? 'tool_call' : 'stop',
              ...(toolCalls ? { toolCalls } : {}),
              usage,
              createdAt: createTimestamp(),
            };
          } else {
            response = await selection.provider.complete(request);
          }
        } catch (error) {
          throw this.ai.normalizeProviderError(error, selection.provider.id);
        }
      }

      for (const proc of this.responseProcessors) {
        response = await proc.process(response, {
          agent: ctx.agent,
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
        });
      }

      for (const h of ctx.hooks) {
        const hookRes: { readonly response?: AiCompletionResponse } | void = await h.afterModel?.({
          agent: ctx.agent,
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          request,
          response,
          provider: selection.provider,
        });
        if (hookRes?.response) response = hookRes.response;
      }

      addUsage(ctx.usage, response.usage);
      await ctx.emit('model_response', {
        providerId: response.providerId,
        model: response.model,
        finishReason: response.finishReason,
        totalTokens: response.usage.totalTokens,
        toolCallCount: response.toolCalls?.length ?? 0,
      });

      if (response.finishReason === 'tool_call' && response.toolCalls && response.toolCalls.length > 0) {
        const pausedOrFailed = await this.executeToolCalls(ctx, response.toolCalls);
        if (pausedOrFailed) return pausedOrFailed;
        continue;
      }

      const finalOutput = await this.runBeforeFinalResponse(
        ctx.hooks,
        ctx.agent,
        ctx.projectId,
        ctx.sessionId,
        response.content,
      );
      ctx.token?.throwIfCancelled();
      this.sessions.appendMessage(ctx.sessionId, { role: 'assistant', content: finalOutput });
      await ctx.emit('assistant_message', { content: finalOutput });
      this.sessions.setStatus(ctx.sessionId, 'completed');
      this.endAgentRun(ctx.agent.id, 'completed');
      await ctx.emit('agent_completed', {
        runId: ctx.runId,
        stepsExecuted: ctx.stepsExecuted,
        toolCallsExecuted: ctx.toolCallsExecuted,
      });
      return {
        runId: ctx.runId,
        agentId: ctx.agent.id,
        sessionId: ctx.sessionId,
        projectId: ctx.projectId,
        status: 'completed',
        output: finalOutput,
        stepsExecuted: ctx.stepsExecuted,
        toolCallsExecuted: ctx.toolCallsExecuted,
        usage: { ...ctx.usage },
        ...(lastProviderId ? { providerId: lastProviderId } : {}),
        ...(lastModel ? { model: lastModel } : {}),
        ...(usedTestStub !== undefined ? { usedTestStub } : {}),
        events: ctx.emitted,
      };
    }

    const message = `Agent "${ctx.agent.id}" exceeded maxSteps (${ctx.maxSteps}) without producing a final response.`;
    this.sessions.setStatus(ctx.sessionId, 'failed');
    this.endAgentRun(ctx.agent.id, 'failed', message);
    await ctx.emit('agent_failed', { code: 'AGENT_MAX_STEPS_EXCEEDED', message });
    return {
      runId: ctx.runId,
      agentId: ctx.agent.id,
      sessionId: ctx.sessionId,
      projectId: ctx.projectId,
      status: 'failed',
      output: '',
      stepsExecuted: ctx.stepsExecuted,
      toolCallsExecuted: ctx.toolCallsExecuted,
      usage: { ...ctx.usage },
      ...(lastProviderId ? { providerId: lastProviderId } : {}),
      ...(lastModel ? { model: lastModel } : {}),
      ...(usedTestStub !== undefined ? { usedTestStub } : {}),
      errorCode: 'AGENT_MAX_STEPS_EXCEEDED',
      errorMessage: message,
      events: ctx.emitted,
    };
  }

  private async executeToolCalls(
    ctx: {
      readonly runId: string;
      readonly agent: AgentDefinition;
      readonly sessionId: string;
      readonly projectId: string;
      readonly principal: SecurityPrincipal;
      readonly correlationId: string;
      readonly hooks: readonly AgentCallbackHooks[];
      readonly emitted: AgentEvent[];
      readonly emit: (type: AgentEvent['type'], payload?: Readonly<Record<string, unknown>>) => Promise<void>;
      readonly usage: { promptTokens: number; completionTokens: number; totalTokens: number };
      stepsExecuted: number;
      toolCallsExecuted: number;
      readonly maxSteps: number;
      readonly maxToolCalls: number;
      readonly delegationDepth: number;
      readonly responseFormat?: 'text' | 'json';
      readonly approve?: ToolApprovalCallback;
      readonly token?: CancellationToken;
      readonly stream: ((ev: AgentStreamEvent) => void) | undefined;
    },
    toolCalls: readonly AiToolCall[],
  ): Promise<Omit<AgentRunResult, 'durationMs'> | undefined> {
    for (let i = 0; i < toolCalls.length; i++) {
      const rawCall = toolCalls[i]!;
      ctx.token?.throwIfCancelled();

      if (ctx.toolCallsExecuted >= ctx.maxToolCalls) {
        const msg = `Agent "${ctx.agent.id}" exceeded maxToolCalls (${ctx.maxToolCalls}).`;
        this.sessions.setStatus(ctx.sessionId, 'failed');
        this.endAgentRun(ctx.agent.id, 'failed', msg);
        await ctx.emit('error', { code: 'AGENT_MAX_TOOL_CALLS_EXCEEDED', message: msg });
        return {
          runId: ctx.runId,
          agentId: ctx.agent.id,
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
          status: 'failed',
          output: '',
          stepsExecuted: ctx.stepsExecuted,
          toolCallsExecuted: ctx.toolCallsExecuted,
          usage: { ...ctx.usage },
          errorCode: 'AGENT_MAX_TOOL_CALLS_EXCEEDED',
          errorMessage: msg,
          events: ctx.emitted,
        };
      }

      const isAllowed =
        ctx.agent.allowedTools.includes('*') || ctx.agent.allowedTools.includes(rawCall.name);
      if (!isAllowed) {
        const msg = `Agent "${ctx.agent.id}" is not permitted to invoke tool "${rawCall.name}".`;
        this.sessions.setStatus(ctx.sessionId, 'failed');
        this.endAgentRun(ctx.agent.id, 'failed', msg);
        await ctx.emit('error', { code: 'AGENT_TOOL_NOT_ALLOWED', toolName: rawCall.name, message: msg });
        return {
          runId: ctx.runId,
          agentId: ctx.agent.id,
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
          status: 'failed',
          output: '',
          stepsExecuted: ctx.stepsExecuted,
          toolCallsExecuted: ctx.toolCallsExecuted,
          usage: { ...ctx.usage },
          errorCode: 'AGENT_TOOL_NOT_ALLOWED',
          errorMessage: msg,
          events: ctx.emitted,
        };
      }

      let toolArgs = rawCall.arguments;
      let shortCircuit: { readonly has: boolean; readonly value: unknown } = { has: false, value: undefined };
      for (const h of ctx.hooks) {
        const pre = await h.beforeTool?.({
          agent: ctx.agent,
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          toolCall: { ...rawCall, arguments: toolArgs },
        });
        if (pre?.args) toolArgs = pre.args;
        if (pre && 'shortCircuitResult' in pre) {
          shortCircuit = { has: true, value: pre.shortCircuitResult };
          break;
        }
      }

      ctx.token?.throwIfCancelled();
      const effectiveCall: AiToolCall = { ...rawCall, arguments: toolArgs };
      ctx.stream?.({
        type: 'tool_call',
        toolName: effectiveCall.name,
        toolCallId: effectiveCall.id,
        agentId: ctx.agent.id,
      });
      await ctx.emit('tool_call', {
        toolName: effectiveCall.name,
        toolCallId: effectiveCall.id,
        arguments: redactObject(effectiveCall.arguments),
      });

      const toolDef = this.tools.getTool(effectiveCall.name);
      if (!shortCircuit.has && toolDef?.requiresApproval && !ctx.approve) {
        const approval = this.approvals.request({
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          agentId: ctx.agent.id,
          action: effectiveCall.name,
          category: 'tool',
          reason: `Agent "${ctx.agent.name}" requested approval to execute "${effectiveCall.name}".`,
          requestedBy: ctx.principal.id,
          rawInput: effectiveCall.arguments,
        });
        this.pendingContinuations.set(approval.id, {
          approvalId: approval.id,
          runId: ctx.runId,
          agentId: ctx.agent.id,
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
          toolCall: effectiveCall,
          remainingToolCalls: toolCalls.slice(i + 1),
          stepsExecuted: ctx.stepsExecuted,
          toolCallsExecuted: ctx.toolCallsExecuted,
          usage: { ...ctx.usage },
          ...(ctx.responseFormat ? { responseFormat: ctx.responseFormat } : {}),
          correlationId: ctx.correlationId,
          maxSteps: ctx.maxSteps,
          maxToolCalls: ctx.maxToolCalls,
          delegationDepth: ctx.delegationDepth,
        });
        while (this.pendingContinuations.size > this.maxPendingContinuations) {
          const oldest = this.pendingContinuations.keys().next();
          if (oldest.done) break;
          this.pendingContinuations.delete(oldest.value);
        }
        this.sessions.setStatus(ctx.sessionId, 'waiting_approval');
        this.endAgentRun(ctx.agent.id, 'paused');
        await ctx.emit('approval_requested', {
          approvalId: approval.id,
          action: approval.action,
          category: approval.category,
        });
        await ctx.emit('agent_paused', { reason: 'waiting_approval', approvalId: approval.id });
        ctx.stream?.({ type: 'approval_requested', approval });
        return {
          runId: ctx.runId,
          agentId: ctx.agent.id,
          sessionId: ctx.sessionId,
          projectId: ctx.projectId,
          status: 'waiting_approval',
          output: `Paused awaiting approval (${approval.id}) for tool "${effectiveCall.name}".`,
          stepsExecuted: ctx.stepsExecuted,
          toolCallsExecuted: ctx.toolCallsExecuted,
          usage: { ...ctx.usage },
          pendingApproval: approval,
          events: ctx.emitted,
        };
      }

      const exec = await measureExecution(async () => {
        if (shortCircuit.has) return shortCircuit.value;
        return this.tools.invoke({
          toolName: effectiveCall.name,
          projectId: ctx.projectId,
          principal: ctx.principal,
          args: effectiveCall.arguments,
          sessionId: ctx.sessionId,
          agentId: ctx.agent.id,
          ...(ctx.approve ? { approve: ctx.approve } : {}),
          ...(ctx.token ? { token: ctx.token } : {}),
        });
      });

      ctx.token?.throwIfCancelled();
      ctx.toolCallsExecuted += 1;
      const serialized = serializeToolOutput(exec.result);
      this.sessions.appendMessage(ctx.sessionId, {
        role: 'tool',
        name: effectiveCall.name,
        toolCallId: effectiveCall.id,
        content: serialized,
      });
      await ctx.emit('tool_result', {
        toolName: effectiveCall.name,
        toolCallId: effectiveCall.id,
        ok: true,
        durationMs: exec.durationMs,
      });
      ctx.stream?.({
        type: 'tool_result',
        toolName: effectiveCall.name,
        toolCallId: effectiveCall.id,
        ok: true,
      });
      for (const h of ctx.hooks) {
        await h.afterTool?.({
          agent: ctx.agent,
          projectId: ctx.projectId,
          sessionId: ctx.sessionId,
          toolCall: effectiveCall,
          result: exec.result,
          ok: true,
          durationMs: exec.durationMs,
        });
      }
    }
    return undefined;
  }

  private buildAllowedToolSpecs(agent: AgentDefinition): readonly AiToolSpec[] {
    const allowAll = agent.allowedTools.includes('*');
    const allowSet = new Set(agent.allowedTools);
    return this.tools
      .listTools()
      .filter((t) => allowAll || allowSet.has(t.name))
      .map((t) => ({
        name: t.name,
        description: t.description,
        ...(t.inputSchema ? { parameters: t.inputSchema } : {}),
      }));
  }

  private async runBeforeFinalResponse(
    hooks: readonly AgentCallbackHooks[],
    agent: AgentDefinition,
    projectId: string,
    sessionId: string,
    initialOutput: string,
  ): Promise<string> {
    let out = initialOutput;
    for (const h of hooks) {
      const res = await h.beforeFinalResponse?.({ agent, projectId, sessionId, output: out });
      if (res?.output !== undefined) out = res.output;
    }
    return out;
  }

  private collectHooks(extra?: AgentCallbackHooks): readonly AgentCallbackHooks[] {
    return extra ? [...this.plugins, extra] : [...this.plugins];
  }

  private async dispatchEvent(event: AgentEvent, hooks: readonly AgentCallbackHooks[]): Promise<void> {
    try {
      this.onEventListener?.(event);
    } catch {
      // Isolate observer failures.
    }
    for (const h of hooks) {
      try {
        await h.onEvent?.(event);
      } catch {
        // Isolate plugin observer failures.
      }
    }
  }

  private requireActiveAgent(agentId: string): AgentDefinition {
    const rec = this.registry.getRecord(agentId);
    if (!rec) {
      throw new LifecycleError(`Agent "${agentId}" is not registered.`, { code: 'AGENT_NOT_FOUND' });
    }
    if (rec.state === 'disposed') {
      throw new LifecycleError(`Agent "${agentId}" has been disposed and cannot execute.`, {
        code: 'AGENT_DISPOSED',
      });
    }
    return rec.definition;
  }

  private beginAgentRun(agentId: string): void {
    const prev = this.activeRuns.get(agentId) ?? 0;
    this.activeRuns.set(agentId, prev + 1);
    const rec = this.registry.getRecord(agentId);
    if (prev === 0 && rec && rec.state !== 'running') {
      this.registry.transition(agentId, 'running');
    }
  }

  private endAgentRun(agentId: string, next: AgentLifecycleState, errorMessage?: string): void {
    const prev = this.activeRuns.get(agentId) ?? 1;
    const remaining = Math.max(0, prev - 1);
    if (remaining === 0) {
      this.activeRuns.delete(agentId);
      const rec = this.registry.getRecord(agentId);
      if (rec && rec.state !== 'disposed' && rec.state !== next) {
        this.registry.transition(agentId, next, {
          ...(errorMessage ? { errorMessage } : {}),
        });
      }
    } else {
      this.activeRuns.set(agentId, remaining);
    }
  }
}
