import {
  createId,
  createTimestamp,
  deepClone,
  deepFreeze,
  measureExecution,
  withTimeout,
} from '@valdevra/utilities';
import { OperationalError, normalizeError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import type { ProjectRecord } from '@valdevra/projects';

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
 * Valdevra Web Studio SDK (VWS) intentionally does not duplicate Valdevra Core agent loops.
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
  readonly scope: 'session' | 'project' | 'workspace';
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
  execute(
    input: TInput,
    context: { readonly projectId: string; readonly principal: SecurityPrincipal },
  ): Promise<TOutput> | TOutput;
}

export interface AgentDefinition {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly allowedTools: readonly string[];
}

export interface AgentSession {
  readonly sessionId: string;
  readonly agentId: string;
  readonly projectId: string;
  readonly status: 'active' | 'completed' | 'failed';
  readonly startedAt: string;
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
  private readonly history: ExecutionHistoryRecord[] = [];
  private readonly maxHistoryEntries: number;

  constructor(
    authorization: AuthorizationEngine,
    options: { readonly maxHistoryEntries?: number } = {},
  ) {
    this.authorization = authorization;
    this.maxHistoryEntries = options.maxHistoryEntries ?? 200;
  }

  public registerTool<TInput = unknown, TOutput = unknown>(
    tool: AgentTool<TInput, TOutput>,
  ): void {
    this.tools.set(tool.name, tool as AgentTool<unknown, unknown>);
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
  }): Promise<TOutput> {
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

    const safePrincipal = deepFreeze(deepClone(input.principal));

    if (tool.requiresApproval) {
      if (!input.approve) {
        this.pushHistory({
          id: createId('hist'),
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
          input: input.args,
        });
      } catch {
        this.pushHistory({
          id: createId('hist'),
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

    const measured = await measureExecution(async () => {
      try {
        const execution = Promise.resolve(
          tool.execute(
            input.args,
            Object.freeze({ projectId: input.projectId, principal: safePrincipal }),
          ),
        );
        const result =
          tool.timeoutMs !== undefined
            ? await withTimeout(execution, tool.timeoutMs, `AgentTool "${input.toolName}"`)
            : await execution;
        return { ok: true as const, result: result as TOutput };
      } catch (error) {
        return { ok: false as const, error };
      }
    });

    if (!measured.result.ok) {
      const normalized = normalizeError(measured.result.error, 'AGENT_TOOL_FAILED');
      this.pushHistory({
        id: createId('hist'),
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
