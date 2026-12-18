import { OperationalError, ValidationError } from '@valdevra/core';
import { AuthorizationError } from '@valdevra/security';
import {
  createId,
  createTimestamp,
  deepClone,
  deepMerge,
  isForbiddenKey,
  redactObject,
} from '@valdevra/utilities';
import type { AiCompletionMessage } from './providers.ts';
import type { AgentSession, AgentSessionStatus } from './valdevra-core.ts';

export type AgentEventType =
  | 'agent_started'
  | 'agent_completed'
  | 'agent_failed'
  | 'agent_paused'
  | 'agent_resumed'
  | 'agent_cancelled'
  | 'user_message'
  | 'assistant_message'
  | 'model_request'
  | 'model_response'
  | 'tool_call'
  | 'tool_result'
  | 'approval_requested'
  | 'approval_resolved'
  | 'state_changed'
  | 'delegation'
  | 'transfer'
  | 'error';

export interface AgentEvent {
  readonly id: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly agentId: string;
  readonly type: AgentEventType;
  readonly timestamp: string;
  readonly correlationId?: string;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export type AgentStateScope = 'project' | 'user' | 'agent' | 'session' | 'temp';

export interface AgentSessionStateSnapshot {
  readonly id: string;
  readonly label?: string;
  readonly createdAt: string;
  readonly sessionState: Readonly<Record<string, unknown>>;
  readonly tempState: Readonly<Record<string, unknown>>;
  readonly messageCount: number;
}

export interface AgentSessionRecord extends AgentSession {
  readonly messages: readonly AiCompletionMessage[];
  readonly events: readonly AgentEvent[];
  readonly version: number;
}

export interface AgentSessionAccessGuard {
  readonly projectId?: string;
  readonly userId?: string;
}

interface MutableSession {
  readonly sessionId: string;
  readonly agentId: string;
  readonly projectId: string;
  readonly userId: string | undefined;
  status: AgentSessionStatus;
  readonly startedAt: string;
  updatedAt: string;
  readonly metadata: Readonly<Record<string, unknown>> | undefined;
  readonly messages: AiCompletionMessage[];
  readonly events: AgentEvent[];
  readonly snapshots: AgentSessionStateSnapshot[];
  version: number;
}

/**
 * In-memory manager for agent sessions, traceable events, and 5-scope working state
 * (`project`, `user`, `agent`, `session`, `temp`). Distinct from long-term `ScopedMemoryStore`.
 * Not durable across process restarts.
 */
export class AgentSessionManager {
  public readonly isDurableAcrossRestarts = false;
  private readonly sessions = new Map<string, MutableSession>();
  private readonly projectState = new Map<string, Record<string, unknown>>();
  private readonly userState = new Map<string, Record<string, unknown>>();
  private readonly agentState = new Map<string, Record<string, unknown>>();
  private readonly sessionState = new Map<string, Record<string, unknown>>();
  private readonly tempState = new Map<string, Record<string, unknown>>();
  private readonly maxSessions: number;
  private readonly maxMessagesPerSession: number;
  private readonly maxEventsPerSession: number;
  private readonly maxSnapshotsPerSession: number;
  private readonly maxScopeBuckets: number;

  constructor(
    options: {
      readonly maxSessions?: number;
      readonly maxMessagesPerSession?: number;
      readonly maxEventsPerSession?: number;
      readonly maxSnapshotsPerSession?: number;
      readonly maxScopeBuckets?: number;
    } = {},
  ) {
    this.maxSessions =
      options.maxSessions !== undefined && Number.isFinite(options.maxSessions)
        ? Math.max(1, Math.floor(options.maxSessions))
        : 500;
    this.maxMessagesPerSession =
      options.maxMessagesPerSession !== undefined && Number.isFinite(options.maxMessagesPerSession)
        ? Math.max(1, Math.floor(options.maxMessagesPerSession))
        : 1000;
    this.maxEventsPerSession =
      options.maxEventsPerSession !== undefined && Number.isFinite(options.maxEventsPerSession)
        ? Math.max(10, Math.floor(options.maxEventsPerSession))
        : 500;
    this.maxSnapshotsPerSession =
      options.maxSnapshotsPerSession !== undefined && Number.isFinite(options.maxSnapshotsPerSession)
        ? Math.max(1, Math.floor(options.maxSnapshotsPerSession))
        : 50;
    this.maxScopeBuckets =
      options.maxScopeBuckets !== undefined && Number.isFinite(options.maxScopeBuckets)
        ? Math.max(1, Math.floor(options.maxScopeBuckets))
        : Math.max(this.maxSessions * 2, 1000);
  }

  public create(input: {
    readonly sessionId?: string;
    readonly agentId: string;
    readonly projectId: string;
    readonly userId?: string;
    readonly initialState?: Readonly<Record<string, unknown>>;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): AgentSessionRecord {
    const sessionId = input.sessionId ?? createId('ags');
    if (this.sessions.has(sessionId)) {
      throw new ValidationError(`Agent session "${sessionId}" already exists.`, {
        code: 'AGENT_SESSION_EXISTS',
      });
    }
    const now = createTimestamp();
    const record: MutableSession = {
      sessionId,
      agentId: input.agentId,
      projectId: input.projectId,
      userId: input.userId,
      status: 'active',
      startedAt: now,
      updatedAt: now,
      metadata: input.metadata ? deepClone(input.metadata) : undefined,
      messages: [],
      events: [],
      snapshots: [],
      version: 1,
    };
    this.sessions.set(sessionId, record);
    this.sessionState.set(sessionId, input.initialState ? deepMerge({}, input.initialState) : {});
    this.tempState.set(sessionId, {});

    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next();
      if (oldest.done) break;
      this.delete(oldest.value);
    }

    return this.toPublic(record);
  }

  public get(sessionId: string, guard?: AgentSessionAccessGuard): AgentSessionRecord | undefined {
    const rec = this.sessions.get(sessionId);
    if (!rec) return undefined;
    this.enforceIsolation(rec, guard);
    return this.toPublic(rec);
  }

  public list(filter: { readonly projectId?: string; readonly userId?: string; readonly agentId?: string } = {}): readonly AgentSessionRecord[] {
    return [...this.sessions.values()]
      .filter(
        (rec) =>
          (!filter.projectId || rec.projectId === filter.projectId) &&
          (!filter.userId || rec.userId === filter.userId) &&
          (!filter.agentId || rec.agentId === filter.agentId),
      )
      .map((rec) => this.toPublic(rec));
  }

  public setStatus(
    sessionId: string,
    status: AgentSessionStatus,
    guard?: AgentSessionAccessGuard,
  ): AgentSessionRecord {
    const rec = this.requireSession(sessionId, guard);
    rec.status = status;
    rec.updatedAt = createTimestamp();
    rec.version += 1;
    return this.toPublic(rec);
  }

  public appendMessage(
    sessionId: string,
    message: AiCompletionMessage,
    guard?: AgentSessionAccessGuard,
  ): void {
    const rec = this.requireSession(sessionId, guard);
    rec.messages.push(deepClone(message));
    if (rec.messages.length > this.maxMessagesPerSession) {
      rec.messages.splice(0, rec.messages.length - this.maxMessagesPerSession);
    }
    rec.updatedAt = createTimestamp();
    rec.version += 1;
  }

  public appendEvent(
    sessionId: string,
    input: {
      readonly type: AgentEventType;
      readonly agentId?: string;
      readonly correlationId?: string;
      readonly payload?: Readonly<Record<string, unknown>>;
    },
    guard?: AgentSessionAccessGuard,
  ): AgentEvent {
    const rec = this.requireSession(sessionId, guard);
    const event: AgentEvent = {
      id: createId('aev'),
      sessionId: rec.sessionId,
      projectId: rec.projectId,
      agentId: input.agentId ?? rec.agentId,
      type: input.type,
      timestamp: createTimestamp(),
      ...(input.correlationId ? { correlationId: input.correlationId } : {}),
      ...(input.payload ? { payload: redactObject(input.payload) } : {}),
    };
    rec.events.push(event);
    if (rec.events.length > this.maxEventsPerSession) {
      rec.events.splice(0, rec.events.length - this.maxEventsPerSession);
    }
    rec.updatedAt = event.timestamp;
    return deepClone(event);
  }

  public getEvents(
    sessionId: string,
    guard?: AgentSessionAccessGuard,
  ): readonly AgentEvent[] {
    const rec = this.requireSession(sessionId, guard);
    return rec.events.map((e) => deepClone(e));
  }

  public setState(
    sessionId: string,
    scope: AgentStateScope,
    key: string,
    value: unknown,
    guard?: AgentSessionAccessGuard,
  ): void {
    if (!key || isForbiddenKey(key)) {
      throw new ValidationError(`Invalid state key "${key}".`, { code: 'INVALID_STATE_KEY' });
    }
    const rec = this.requireSession(sessionId, guard);
    const bucket = this.getOrCreateScopeBucket(rec, scope);
    bucket[key] = deepClone(value);
    rec.updatedAt = createTimestamp();
    rec.version += 1;
    this.appendEvent(sessionId, {
      type: 'state_changed',
      payload: { scope, keys: [key] },
    });
  }

  public mergeState(
    sessionId: string,
    scope: AgentStateScope,
    patch: Readonly<Record<string, unknown>>,
    guard?: AgentSessionAccessGuard,
  ): Readonly<Record<string, unknown>> {
    const rec = this.requireSession(sessionId, guard);
    const { map, bucketKey } = this.resolveScopeTarget(rec, scope);
    const existing = map.get(bucketKey) ?? {};
    const merged = deepMerge(existing, patch);
    this.writeScopeBucket(scope, map, bucketKey, merged);
    rec.updatedAt = createTimestamp();
    rec.version += 1;
    const keys = Object.keys(patch).filter((k) => !isForbiddenKey(k));
    if (keys.length > 0) {
      this.appendEvent(sessionId, {
        type: 'state_changed',
        payload: { scope, keys },
      });
    }
    return deepClone(merged);
  }

  public getState(
    sessionId: string,
    scope: AgentStateScope,
    guard?: AgentSessionAccessGuard,
  ): Readonly<Record<string, unknown>> {
    const rec = this.requireSession(sessionId, guard);
    const { map, bucketKey } = this.resolveScopeTarget(rec, scope);
    return deepClone(map.get(bucketKey) ?? {});
  }

  /**
   * Returns merged state across all 5 scopes (precedence: project < user < agent < session < temp).
   */
  public getMergedState(
    sessionId: string,
    guard?: AgentSessionAccessGuard,
  ): Readonly<Record<string, unknown>> {
    const rec = this.requireSession(sessionId, guard);
    const project = this.projectState.get(rec.projectId) ?? {};
    const user = rec.userId
      ? (this.userState.get(this.scopePairKey(rec.projectId, rec.userId)) ?? {})
      : {};
    const agent = this.agentState.get(this.scopePairKey(rec.projectId, rec.agentId)) ?? {};
    const session = this.sessionState.get(rec.sessionId) ?? {};
    const temp = this.tempState.get(rec.sessionId) ?? {};
    return deepMerge({}, project, user, agent, session, temp);
  }

  public clearTemp(sessionId: string, guard?: AgentSessionAccessGuard): void {
    const rec = this.requireSession(sessionId, guard);
    this.tempState.set(rec.sessionId, {});
    rec.updatedAt = createTimestamp();
  }

  public createSnapshot(
    sessionId: string,
    label?: string,
    guard?: AgentSessionAccessGuard,
  ): AgentSessionStateSnapshot {
    const rec = this.requireSession(sessionId, guard);
    const snapshot: AgentSessionStateSnapshot = {
      id: createId('snp'),
      ...(label ? { label } : {}),
      createdAt: createTimestamp(),
      sessionState: deepClone(this.sessionState.get(rec.sessionId) ?? {}),
      tempState: deepClone(this.tempState.get(rec.sessionId) ?? {}),
      messageCount: rec.messages.length,
    };
    rec.snapshots.push(snapshot);
    if (rec.snapshots.length > this.maxSnapshotsPerSession) {
      rec.snapshots.splice(0, rec.snapshots.length - this.maxSnapshotsPerSession);
    }
    return deepClone(snapshot);
  }

  public restoreSnapshot(
    sessionId: string,
    snapshotId: string,
    guard?: AgentSessionAccessGuard,
  ): AgentSessionStateSnapshot {
    const rec = this.requireSession(sessionId, guard);
    const found = rec.snapshots.find((s) => s.id === snapshotId);
    if (!found) {
      throw new OperationalError(`Snapshot "${snapshotId}" not found in session "${sessionId}".`, {
        code: 'AGENT_SNAPSHOT_NOT_FOUND',
      });
    }
    this.sessionState.set(rec.sessionId, deepMerge({}, found.sessionState));
    this.tempState.set(rec.sessionId, deepMerge({}, found.tempState));
    rec.messages.length = Math.min(rec.messages.length, found.messageCount);
    rec.updatedAt = createTimestamp();
    rec.version += 1;
    this.appendEvent(sessionId, {
      type: 'state_changed',
      payload: { restoredSnapshotId: snapshotId },
    });
    return deepClone(found);
  }

  public getSnapshots(
    sessionId: string,
    guard?: AgentSessionAccessGuard,
  ): readonly AgentSessionStateSnapshot[] {
    const rec = this.requireSession(sessionId, guard);
    return rec.snapshots.map((s) => deepClone(s));
  }

  public delete(sessionId: string, guard?: AgentSessionAccessGuard): boolean {
    const rec = this.sessions.get(sessionId);
    if (!rec) return false;
    this.enforceIsolation(rec, guard);
    this.sessionState.delete(sessionId);
    this.tempState.delete(sessionId);
    return this.sessions.delete(sessionId);
  }

  private resolveScopeTarget(
    rec: MutableSession,
    scope: AgentStateScope,
  ): { readonly map: Map<string, Record<string, unknown>>; readonly bucketKey: string } {
    switch (scope) {
      case 'project':
        return { map: this.projectState, bucketKey: rec.projectId };
      case 'user':
        if (!rec.userId) {
          throw new ValidationError('Cannot access "user" state scope on a session without userId.', {
            code: 'SESSION_USER_MISSING',
          });
        }
        return { map: this.userState, bucketKey: this.scopePairKey(rec.projectId, rec.userId) };
      case 'agent':
        return { map: this.agentState, bucketKey: this.scopePairKey(rec.projectId, rec.agentId) };
      case 'session':
        return { map: this.sessionState, bucketKey: rec.sessionId };
      case 'temp':
        return { map: this.tempState, bucketKey: rec.sessionId };
    }
  }

  private scopePairKey(projectId: string, second: string): string {
    return JSON.stringify([projectId, second]);
  }

  private writeScopeBucket(
    scope: AgentStateScope,
    map: Map<string, Record<string, unknown>>,
    bucketKey: string,
    bucket: Record<string, unknown>,
  ): void {
    map.delete(bucketKey);
    map.set(bucketKey, bucket);
    if (scope === 'project' || scope === 'user' || scope === 'agent') {
      while (map.size > this.maxScopeBuckets) {
        const oldest = map.keys().next();
        if (oldest.done) break;
        map.delete(oldest.value);
      }
    }
  }

  private getOrCreateScopeBucket(
    rec: MutableSession,
    scope: AgentStateScope,
  ): Record<string, unknown> {
    const { map, bucketKey } = this.resolveScopeTarget(rec, scope);
    let bucket = map.get(bucketKey);
    if (!bucket) {
      bucket = {};
      this.writeScopeBucket(scope, map, bucketKey, bucket);
    }
    return bucket;
  }

  private requireSession(sessionId: string, guard?: AgentSessionAccessGuard): MutableSession {
    const rec = this.sessions.get(sessionId);
    if (!rec) {
      throw new OperationalError(`Agent session "${sessionId}" does not exist.`, {
        code: 'AGENT_SESSION_NOT_FOUND',
      });
    }
    this.enforceIsolation(rec, guard);
    return rec;
  }

  private enforceIsolation(rec: MutableSession, guard?: AgentSessionAccessGuard): void {
    if (!guard) return;
    if (guard.projectId !== undefined && rec.projectId !== guard.projectId) {
      throw new AuthorizationError(
        `Session "${rec.sessionId}" does not belong to project "${guard.projectId}".`,
        { sessionId: rec.sessionId, requestedProjectId: guard.projectId },
      );
    }
    if (guard.userId !== undefined && rec.userId !== undefined && rec.userId !== guard.userId) {
      throw new AuthorizationError(
        `Session "${rec.sessionId}" is isolated to a different user.`,
        { sessionId: rec.sessionId },
      );
    }
  }

  private toPublic(rec: MutableSession): AgentSessionRecord {
    return {
      sessionId: rec.sessionId,
      agentId: rec.agentId,
      projectId: rec.projectId,
      ...(rec.userId !== undefined ? { userId: rec.userId } : {}),
      status: rec.status,
      startedAt: rec.startedAt,
      updatedAt: rec.updatedAt,
      ...(rec.metadata !== undefined ? { metadata: deepClone(rec.metadata) } : {}),
      messages: rec.messages.map((m) => deepClone(m)),
      events: rec.events.map((e) => deepClone(e)),
      version: rec.version,
    };
  }
}
