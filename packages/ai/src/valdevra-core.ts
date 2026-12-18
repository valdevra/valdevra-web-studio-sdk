import type { PermissionScope } from '@valdevra/types';
import {
  createId,
  createTimestamp,
  deepClone,
  deepFreeze,
  measureExecution,
  retryWithBackoff,
  withTimeout,
  type CancellationToken,
} from '@valdevra/utilities';
import { OperationalError, ValidationError, normalizeError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import type { ProjectRecord } from '@valdevra/projects';

export type AgentType =
  | 'llm'
  | 'sequential'
  | 'parallel'
  | 'loop'
  | 'custom'
  | 'tool_using'
  | 'coordinator'
  | 'planner'
  | 'research'
  | 'coder'
  | 'reviewer'
  | 'debugger'
  | 'verifier';

export interface AgentExecutionLimits {
  readonly maxSteps?: number;
  readonly maxToolCalls?: number;
  readonly timeoutMs?: number;
  readonly maxDelegationDepth?: number;
  readonly maxIterations?: number;
}

export interface AgentCustomHandlerInput {
  readonly objective: string;
  readonly projectId: string;
  readonly sessionId: string;
  readonly agentId: string;
  readonly state: Readonly<Record<string, unknown>>;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
  readonly principal: SecurityPrincipal;
  readonly token?: CancellationToken;
}

export interface AgentCustomHandlerOutput {
  readonly output: string;
  readonly data?: unknown;
  readonly statePatch?: Readonly<Record<string, unknown>>;
  readonly nextAgentId?: string | 'done';
}

export type AgentCustomHandler = (
  input: AgentCustomHandlerInput,
) => Promise<AgentCustomHandlerOutput> | AgentCustomHandlerOutput;

export interface ToolCredentialReference {
  readonly name: string;
  readonly scope: string;
  readonly required?: boolean;
}

export interface ToolCredentialProvider {
  resolve(input: {
    readonly name: string;
    readonly scope: string;
    readonly projectId: string;
    readonly principal: SecurityPrincipal;
  }): Promise<string | undefined> | string | undefined;
}

export type AgentToolKind =
  | 'function'
  | 'async'
  | 'long_running'
  | 'streaming'
  | 'authenticated'
  | 'structured'
  | 'agent'
  | 'builtin'
  | 'custom';

export interface AgentToolExecutionContext {
  readonly projectId: string;
  readonly principal: SecurityPrincipal;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly token?: CancellationToken;
  readonly credentials?: Readonly<Record<string, string>>;
  readonly reportProgress?: (update: { readonly progress: number; readonly message?: string }) => void;
}

export interface ProjectSummaryIndex {
  readonly projectId: string;
  readonly framework: string;
  readonly capabilities: readonly string[];
  readonly fileCount: number;
  readonly summary: string;
}

export interface ProjectIndexEntry {
  readonly path: string;
  readonly language?: string;
  readonly byteLength?: number;
  readonly symbols?: readonly string[];
}

export interface ProjectIndexer {
  indexProject(project: ProjectRecord, files: readonly ProjectIndexEntry[]): Promise<ProjectSummaryIndex>;
  invalidateProject(projectId: string): Promise<void>;
}

/**
 * Integration contract implemented by Valdevra Core.
 * VWS provides reusable agent runtime primitives without duplicating Valdevra Core's proprietary engine.
 */
export interface ProjectIntelligenceProvider {
  readonly id: string;
  summarizeProject(project: ProjectRecord, files: readonly string[]): Promise<ProjectSummaryIndex>;
}

/**
 * Deterministic metadata-only intelligence provider (no LLM loop or network calls).
 */
export class DefaultProjectIntelligenceProvider implements ProjectIntelligenceProvider {
  public readonly id = 'default-metadata-intelligence';

  public async summarizeProject(
    project: ProjectRecord,
    files: readonly string[],
  ): Promise<ProjectSummaryIndex> {
    const extCounts = new Map<string, number>();
    for (const file of files) {
      const dot = file.lastIndexOf('.');
      const ext = dot !== -1 ? file.slice(dot + 1).toLowerCase() : 'other';
      extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
    }
    const topExts = [...extCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([ext, count]) => `.${ext} (${count})`)
      .join(', ');
    const capabilitySummary =
      project.capabilities.length > 0 ? project.capabilities.join(', ') : 'none';
    return {
      projectId: project.id,
      framework: project.framework,
      capabilities: [...project.capabilities],
      fileCount: files.length,
      summary: `Project "${project.name}" (${project.framework}) contains ${files.length} file(s)${topExts ? ` [${topExts}]` : ''} with capabilities: ${capabilitySummary}.`,
    };
  }
}

export interface ContextChunk {
  readonly id: string;
  readonly sourcePath: string;
  readonly excerpt: string;
  readonly score: number;
}

export interface ContextRetriever {
  retrieve(input: {
    readonly projectId: string;
    readonly query: string;
    readonly limit?: number;
  }): Promise<readonly ContextChunk[]>;
}

export interface MemoryEntry {
  readonly key: string;
  readonly scope: 'session' | 'project' | 'workspace' | 'user' | 'agent';
  readonly value: unknown;
  readonly updatedAt: string;
}

export interface MemoryStore {
  get(scope: MemoryEntry['scope'], key: string): Promise<MemoryEntry | undefined>;
  set(scope: MemoryEntry['scope'], key: string, value: unknown): Promise<MemoryEntry>;
  delete(scope: MemoryEntry['scope'], key: string): Promise<boolean>;
  list(scope?: MemoryEntry['scope']): Promise<readonly MemoryEntry[]>;
}

/**
 * In-memory implementation of MemoryStore for testing and single-session Valdevra Core integration.
 * Not persistent across process restarts.
 */
export class InMemoryMemoryStore implements MemoryStore {
  public readonly isDurableAcrossRestarts = false;
  private readonly store = new Map<string, MemoryEntry>();
  private readonly maxEntries: number;

  constructor(options: { readonly maxEntries?: number } = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 2000);
  }

  public async get(scope: MemoryEntry['scope'], key: string): Promise<MemoryEntry | undefined> {
    const found = this.store.get(`${scope}:${key}`);
    return found ? deepClone(found) : undefined;
  }

  public async set(
    scope: MemoryEntry['scope'],
    key: string,
    value: unknown,
  ): Promise<MemoryEntry> {
    const storageKey = `${scope}:${key}`;
    const entry: MemoryEntry = {
      key,
      scope,
      value: deepClone(value),
      updatedAt: createTimestamp(),
    };
    this.store.delete(storageKey);
    this.store.set(storageKey, entry);
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next();
      if (oldest.done) break;
      this.store.delete(oldest.value);
    }
    return deepClone(entry);
  }

  public async delete(scope: MemoryEntry['scope'], key: string): Promise<boolean> {
    return this.store.delete(`${scope}:${key}`);
  }

  public async list(scope?: MemoryEntry['scope']): Promise<readonly MemoryEntry[]> {
    return [...this.store.values()]
      .filter((entry) => !scope || entry.scope === scope)
      .map((entry) => deepClone(entry));
  }
}

export interface SkillDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly requiredTools: readonly string[];
  readonly tags?: readonly string[];
}

export interface KnowledgeReference {
  readonly id: string;
  readonly title: string;
  readonly source: string;
  readonly summary: string;
  readonly tags?: readonly string[];
}

export interface ExecutionHistoryRecord {
  readonly id: string;
  readonly sessionId?: string;
  readonly projectId: string;
  readonly actorId: string;
  readonly kind: 'tool' | 'agent' | 'task';
  readonly name: string;
  readonly status: 'completed' | 'failed' | 'denied';
  readonly durationMs: number;
  readonly timestamp: string;
  readonly errorCode?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ExecutionHistoryStore {
  readonly isDurableAcrossRestarts: boolean;
  record(entry: ExecutionHistoryRecord): Promise<void>;
  list(filter?: {
    readonly projectId?: string;
    readonly kind?: ExecutionHistoryRecord['kind'];
    readonly limit?: number;
  }): Promise<readonly ExecutionHistoryRecord[]>;
  clear(): Promise<void>;
}

/**
 * Single-process bounded in-memory execution history store.
 * Not persistent across process restarts.
 */
export class InMemoryExecutionHistoryStore implements ExecutionHistoryStore {
  public readonly isDurableAcrossRestarts = false;
  private readonly records: ExecutionHistoryRecord[] = [];
  private readonly maxEntries: number;

  constructor(options: { readonly maxEntries?: number } = {}) {
    this.maxEntries = options.maxEntries ?? 200;
  }

  public async record(entry: ExecutionHistoryRecord): Promise<void> {
    this.records.push(deepClone(entry));
    if (this.records.length > this.maxEntries) {
      this.records.splice(0, this.records.length - this.maxEntries);
    }
  }

  public async list(
    filter: {
      readonly projectId?: string;
      readonly kind?: ExecutionHistoryRecord['kind'];
      readonly limit?: number;
    } = {},
  ): Promise<readonly ExecutionHistoryRecord[]> {
    let matches = this.records.filter(
      (entry) =>
        (!filter.projectId || entry.projectId === filter.projectId) &&
        (!filter.kind || entry.kind === filter.kind),
    );
    if (filter.limit !== undefined && filter.limit >= 0) {
      matches = filter.limit === 0 ? [] : matches.slice(-filter.limit);
    }
    return matches.map((entry) => deepClone(entry));
  }

  public async clear(): Promise<void> {
    this.records.length = 0;
  }
}

export interface AgentTool<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly description: string;
  readonly requiresApproval: boolean;
  readonly timeoutMs?: number;
  readonly kind?: AgentToolKind;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly requiredPermissions?: readonly { readonly scope: PermissionScope; readonly action: string }[];
  readonly requiredCredentials?: readonly ToolCredentialReference[];
  readonly validateInput?: (input: unknown) => TInput;
  readonly retries?: number;
  readonly retryDelayMs?: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
  execute(input: TInput, context: AgentToolExecutionContext): Promise<TOutput> | TOutput;
}

export interface AgentDefinition {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly allowedTools: readonly string[];
  readonly description?: string;
  readonly purpose?: string;
  readonly instructions?: string;
  readonly type?: AgentType;
  readonly model?: string;
  readonly providerId?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly capabilities?: readonly string[];
  readonly memoryScopes?: readonly ('project' | 'user' | 'agent')[];
  readonly limits?: AgentExecutionLimits;
  readonly permissions?: readonly string[];
  readonly subAgents?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly handler?: AgentCustomHandler;
}

export type AgentSessionStatus =
  | 'active'
  | 'paused'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface AgentSession {
  readonly sessionId: string;
  readonly agentId: string;
  readonly projectId: string;
  readonly status: AgentSessionStatus;
  readonly startedAt: string;
  readonly userId?: string;
  readonly updatedAt?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AgentTeam {
  readonly id: string;
  readonly name: string;
  readonly leadAgentId: string;
  readonly members: readonly AgentDefinition[];
}

export interface TaskDelegation {
  readonly id: string;
  readonly fromAgentId: string;
  readonly toAgentId: string;
  readonly projectId: string;
  readonly objective: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly status: 'queued' | 'in_progress' | 'completed' | 'failed';
  readonly createdAt: string;
}

export interface AgentExecutionContext {
  readonly session: AgentSession;
  readonly projectId: string;
  readonly principal: SecurityPrincipal;
  readonly memory: MemoryStore;
  readonly tools: ToolBroker;
  readonly history?: ExecutionHistoryStore;
  readonly skills?: readonly SkillDefinition[];
}

/**
 * External agent executor interface satisfied by Valdevra Core.
 */
export interface AgentExecutor {
  readonly id: string;
  execute(
    agent: AgentDefinition,
    objective: string,
    context: AgentExecutionContext,
  ): Promise<{
    readonly status: 'completed' | 'failed';
    readonly summary: string;
    readonly output?: unknown;
  }>;
}

export interface EngineeringTaskPlan {
  readonly id: string;
  readonly projectId: string;
  readonly objective: string;
  readonly steps: readonly {
    readonly id: string;
    readonly title: string;
    readonly kind: 'plan' | 'codegen' | 'modify' | 'test' | 'debug' | 'review';
  }[];
}

export interface CodeReviewFinding {
  readonly filePath: string;
  readonly line?: number;
  readonly severity: 'info' | 'warning' | 'error';
  readonly message: string;
  readonly suggestion?: string;
}

export interface CodeReviewReport {
  readonly projectId: string;
  readonly summary: string;
  readonly approved: boolean;
  readonly findings: readonly CodeReviewFinding[];
  readonly createdAt: string;
}

export interface TestResultSummary {
  readonly projectId: string;
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly durationMs: number;
  readonly failures?: readonly { readonly name: string; readonly message: string }[];
}

export interface DebugSession {
  readonly id: string;
  readonly projectId: string;
  readonly status: 'open' | 'paused' | 'resolved';
  readonly hypothesis?: string;
  readonly startedAt: string;
  readonly resolvedAt?: string;
}

export type ToolApprovalCallback = (request: {
  readonly toolName: string;
  readonly projectId: string;
  readonly principal: SecurityPrincipal;
  readonly input: unknown;
}) => Promise<boolean> | boolean;

export class ToolBroker {
  private readonly tools = new Map<string, AgentTool<unknown, unknown>>();
  private readonly authorization: AuthorizationEngine;
  private readonly credentials: ToolCredentialProvider | undefined;
  private readonly history: ExecutionHistoryRecord[] = [];
  private readonly maxHistoryEntries: number;

  constructor(
    authorization: AuthorizationEngine,
    options: {
      readonly maxHistoryEntries?: number;
      readonly credentials?: ToolCredentialProvider;
    } = {},
  ) {
    this.authorization = authorization;
    this.credentials = options.credentials;
    this.maxHistoryEntries = options.maxHistoryEntries ?? 200;
  }

  public registerTool<TInput = unknown, TOutput = unknown>(
    tool: AgentTool<TInput, TOutput>,
  ): void {
    this.tools.set(tool.name, tool as AgentTool<unknown, unknown>);
  }

  public unregisterTool(name: string): boolean {
    return this.tools.delete(name);
  }

  public getTool(name: string): AgentTool<unknown, unknown> | undefined {
    return this.tools.get(name);
  }

  public hasTool(name: string): boolean {
    return this.tools.has(name);
  }

  public listTools(): readonly AgentTool<unknown, unknown>[] {
    return [...this.tools.values()];
  }

  public getHistory(projectId?: string): readonly ExecutionHistoryRecord[] {
    const items = projectId
      ? this.history.filter((entry) => entry.projectId === projectId)
      : this.history;
    return items.map((entry) => deepClone(entry));
  }

  public clearHistory(): void {
    this.history.length = 0;
  }

  public async invoke<TInput = unknown, TOutput = unknown>(input: {
    readonly toolName: string;
    readonly projectId: string;
    readonly principal: SecurityPrincipal;
    readonly args: TInput;
    readonly approve?: ToolApprovalCallback;
    readonly sessionId?: string;
    readonly agentId?: string;
    readonly token?: CancellationToken;
    readonly credentials?: ToolCredentialProvider;
    readonly reportProgress?: AgentToolExecutionContext['reportProgress'];
  }): Promise<TOutput> {
    input.token?.throwIfCancelled();

    try {
      this.authorization.authorizeOrThrow({
        principal: input.principal,
        scope: 'tool',
        action: 'execute',
        projectId: input.projectId,
        resourceId: input.toolName,
      });
    } catch (error) {
      const normalized = normalizeError(error, 'TOOL_AUTHORIZATION_DENIED');
      this.pushHistory({
        id: createId('hist'),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        projectId: input.projectId,
        actorId: input.principal.id,
        kind: 'tool',
        name: input.toolName,
        status: 'denied',
        durationMs: 0,
        timestamp: createTimestamp(),
        errorCode: normalized.code,
      });
      throw error;
    }

    const tool = this.tools.get(input.toolName);
    if (!tool) {
      this.pushHistory({
        id: createId('hist'),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        projectId: input.projectId,
        actorId: input.principal.id,
        kind: 'tool',
        name: input.toolName,
        status: 'failed',
        durationMs: 0,
        timestamp: createTimestamp(),
        errorCode: 'AGENT_TOOL_NOT_FOUND',
      });
      throw new OperationalError(`Agent tool "${input.toolName}" is not registered.`, {
        code: 'AGENT_TOOL_NOT_FOUND',
      });
    }

    if (tool.requiredPermissions) {
      for (const perm of tool.requiredPermissions) {
        try {
          this.authorization.authorizeOrThrow({
            principal: input.principal,
            scope: perm.scope,
            action: perm.action,
            projectId: input.projectId,
            resourceId: input.toolName,
          });
        } catch (error) {
          const normalized = normalizeError(error, 'TOOL_PERMISSION_DENIED');
          this.pushHistory({
            id: createId('hist'),
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            projectId: input.projectId,
            actorId: input.principal.id,
            kind: 'tool',
            name: input.toolName,
            status: 'denied',
            durationMs: 0,
            timestamp: createTimestamp(),
            errorCode: normalized.code,
          });
          throw error;
        }
      }
    }

    let validatedArgs: unknown = input.args;
    if (tool.validateInput) {
      try {
        validatedArgs = tool.validateInput(input.args);
      } catch (error) {
        const errObj =
          error instanceof ValidationError
            ? error
            : new ValidationError(
                `Invalid input for tool "${input.toolName}": ${error instanceof Error ? error.message : String(error)}`,
                { code: 'TOOL_INPUT_INVALID', metadata: { toolName: input.toolName } },
              );
        this.pushHistory({
          id: createId('hist'),
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          projectId: input.projectId,
          actorId: input.principal.id,
          kind: 'tool',
          name: input.toolName,
          status: 'failed',
          durationMs: 0,
          timestamp: createTimestamp(),
          errorCode: errObj.code,
        });
        throw errObj;
      }
    }

    const safePrincipal = deepFreeze(deepClone(input.principal));

    if (tool.requiresApproval) {
      if (!input.approve) {
        this.pushHistory({
          id: createId('hist'),
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          projectId: input.projectId,
          actorId: input.principal.id,
          kind: 'tool',
          name: input.toolName,
          status: 'denied',
          durationMs: 0,
          timestamp: createTimestamp(),
          errorCode: 'TOOL_APPROVAL_REQUIRED',
        });
        throw new AuthorizationError(
          `Tool "${input.toolName}" requires explicit approval before execution.`,
          { projectId: input.projectId, toolName: input.toolName },
        );
      }
      let approved: boolean;
      try {
        approved = await input.approve({
          toolName: input.toolName,
          projectId: input.projectId,
          principal: safePrincipal,
          input: validatedArgs,
        });
      } catch {
        this.pushHistory({
          id: createId('hist'),
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          projectId: input.projectId,
          actorId: input.principal.id,
          kind: 'tool',
          name: input.toolName,
          status: 'denied',
          durationMs: 0,
          timestamp: createTimestamp(),
          errorCode: 'TOOL_APPROVAL_ERROR',
        });
        throw new AuthorizationError(`Approval check failed for tool "${input.toolName}".`, {
          projectId: input.projectId,
          toolName: input.toolName,
        });
      }
      if (!approved) {
        this.pushHistory({
          id: createId('hist'),
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          projectId: input.projectId,
          actorId: input.principal.id,
          kind: 'tool',
          name: input.toolName,
          status: 'denied',
          durationMs: 0,
          timestamp: createTimestamp(),
          errorCode: 'TOOL_APPROVAL_DENIED',
        });
        throw new AuthorizationError(`Approval denied for tool "${input.toolName}".`, {
          projectId: input.projectId,
          toolName: input.toolName,
        });
      }
    }

    let resolvedCredentials: Record<string, string> | undefined;
    if (tool.requiredCredentials && tool.requiredCredentials.length > 0) {
      const provider = input.credentials ?? this.credentials;
      resolvedCredentials = {};
      for (const ref of tool.requiredCredentials) {
        const value = provider
          ? await provider.resolve({
              name: ref.name,
              scope: ref.scope,
              projectId: input.projectId,
              principal: safePrincipal,
            })
          : undefined;
        if (value === undefined && ref.required !== false) {
          this.pushHistory({
            id: createId('hist'),
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            projectId: input.projectId,
            actorId: input.principal.id,
            kind: 'tool',
            name: input.toolName,
            status: 'denied',
            durationMs: 0,
            timestamp: createTimestamp(),
            errorCode: 'TOOL_CREDENTIAL_MISSING',
          });
          throw new AuthorizationError(
            `Tool "${input.toolName}" requires credential "${ref.name}" (scope "${ref.scope}").`,
            { projectId: input.projectId, toolName: input.toolName, credentialName: ref.name },
          );
        }
        if (value !== undefined) {
          resolvedCredentials[ref.name] = value;
        }
      }
    }

    const execContext: AgentToolExecutionContext = Object.freeze({
      projectId: input.projectId,
      principal: safePrincipal,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.token ? { token: input.token } : {}),
      ...(resolvedCredentials ? { credentials: Object.freeze(resolvedCredentials) } : {}),
      ...(input.reportProgress ? { reportProgress: input.reportProgress } : {}),
    });

    const runOnce = async (): Promise<TOutput> => {
      input.token?.throwIfCancelled();
      const execution = Promise.resolve(tool.execute(validatedArgs, execContext));
      const result =
        tool.timeoutMs !== undefined
          ? await withTimeout(execution, tool.timeoutMs, `AgentTool "${input.toolName}"`)
          : await execution;
      return result as TOutput;
    };

    const maxAttempts = Math.max(1, 1 + Math.floor(tool.retries ?? 0));
    const measured = await measureExecution(async () => {
      try {
        const result =
          maxAttempts > 1
            ? await retryWithBackoff(() => runOnce(), {
                maxAttempts,
                initialDelayMs: tool.retryDelayMs ?? 25,
                shouldRetry: (error) =>
                  !(error instanceof AuthorizationError) && !(error instanceof ValidationError),
                ...(input.token ? { token: input.token } : {}),
              })
            : await runOnce();
        return { ok: true as const, result };
      } catch (error) {
        return { ok: false as const, error };
      }
    });

    if (!measured.result.ok) {
      const normalized = normalizeError(measured.result.error, 'AGENT_TOOL_FAILED');
      this.pushHistory({
        id: createId('hist'),
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        projectId: input.projectId,
        actorId: input.principal.id,
        kind: 'tool',
        name: input.toolName,
        status: 'failed',
        durationMs: measured.durationMs,
        timestamp: createTimestamp(),
        errorCode: normalized.code,
      });
      throw measured.result.error;
    }

    this.pushHistory({
      id: createId('hist'),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      projectId: input.projectId,
      actorId: input.principal.id,
      kind: 'tool',
      name: input.toolName,
      status: 'completed',
      durationMs: measured.durationMs,
      timestamp: createTimestamp(),
    });
    return measured.result.result;
  }

  private pushHistory(entry: ExecutionHistoryRecord): void {
    this.history.push(entry);
    if (this.history.length > this.maxHistoryEntries) {
      this.history.splice(0, this.history.length - this.maxHistoryEntries);
    }
  }
}
