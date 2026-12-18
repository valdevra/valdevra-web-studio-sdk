import { OperationalError, ValidationError } from '@valdevra/core';
import { AuthorizationError } from '@valdevra/security';
import { createId, createTimestamp, deepClone } from '@valdevra/utilities';

export type ScopedMemoryScope = 'project' | 'user' | 'agent';

export interface ScopedMemoryAccessContext {
  readonly projectId: string;
  readonly userId?: string;
  readonly agentId?: string;
}

export interface ScopedMemoryRecord {
  readonly id: string;
  readonly scope: ScopedMemoryScope;
  readonly projectId: string;
  readonly ownerId: string;
  readonly agentId?: string;
  readonly content: string;
  readonly tags: readonly string[];
  readonly importance: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ScopedMemoryQuery {
  readonly text?: string;
  readonly scopes?: readonly ScopedMemoryScope[];
  readonly tags?: readonly string[];
  readonly limit?: number;
  readonly minImportance?: number;
}

export interface ScopedMemorySearchResult {
  readonly record: ScopedMemoryRecord;
  readonly score: number;
}

export interface ScopedMemoryStore {
  readonly isDurableAcrossRestarts: boolean;
  ingest(
    input: {
      readonly id?: string;
      readonly scope: ScopedMemoryScope;
      readonly content: string;
      readonly tags?: readonly string[];
      readonly importance?: number;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
    access: ScopedMemoryAccessContext,
  ): Promise<ScopedMemoryRecord>;
  get(id: string, access: ScopedMemoryAccessContext): Promise<ScopedMemoryRecord | undefined>;
  update(
    id: string,
    patch: {
      readonly content?: string;
      readonly tags?: readonly string[];
      readonly importance?: number;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
    access: ScopedMemoryAccessContext,
  ): Promise<ScopedMemoryRecord>;
  delete(id: string, access: ScopedMemoryAccessContext): Promise<boolean>;
  search(
    query: ScopedMemoryQuery,
    access: ScopedMemoryAccessContext,
  ): Promise<readonly ScopedMemorySearchResult[]>;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length > 1);
}

function canReadMemory(record: ScopedMemoryRecord, access: ScopedMemoryAccessContext): boolean {
  if (record.projectId !== access.projectId) return false;
  if (record.scope === 'user') {
    return access.userId !== undefined && record.ownerId === access.userId;
  }
  if (record.scope === 'agent') {
    return access.agentId !== undefined && record.agentId === access.agentId;
  }
  return true;
}

/**
 * Long-term searchable memory store, explicitly separate from session working state.
 * Enforces project, user, and agent isolation boundaries. Not durable across restarts.
 */
export class InMemoryScopedMemoryStore implements ScopedMemoryStore {
  public readonly isDurableAcrossRestarts = false;
  private readonly records = new Map<string, ScopedMemoryRecord>();
  private readonly maxEntries: number;

  constructor(options: { readonly maxEntries?: number } = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 2000);
  }

  public async ingest(
    input: {
      readonly id?: string;
      readonly scope: ScopedMemoryScope;
      readonly content: string;
      readonly tags?: readonly string[];
      readonly importance?: number;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
    access: ScopedMemoryAccessContext,
  ): Promise<ScopedMemoryRecord> {
    if (!input.content.trim()) {
      throw new ValidationError('Memory content must be non-empty.', { code: 'MEMORY_CONTENT_EMPTY' });
    }
    if (input.scope === 'user' && !access.userId) {
      throw new ValidationError('User-scoped memory requires access.userId.', {
        code: 'MEMORY_USER_REQUIRED',
      });
    }
    if (input.scope === 'agent' && !access.agentId) {
      throw new ValidationError('Agent-scoped memory requires access.agentId.', {
        code: 'MEMORY_AGENT_REQUIRED',
      });
    }

    const id = input.id ?? createId('mem');
    const existing = this.records.get(id);
    if (existing && !canReadMemory(existing, access)) {
      throw new AuthorizationError(`Memory record "${id}" is outside the caller's isolation scope.`, {
        memoryId: id,
        projectId: access.projectId,
      });
    }
    if (existing && existing.scope !== input.scope) {
      throw new ValidationError(
        `Memory record "${id}" already exists with scope "${existing.scope}" and cannot be overwritten as "${input.scope}".`,
        { code: 'MEMORY_SCOPE_MISMATCH' },
      );
    }
    const now = createTimestamp();
    const rawImportance = input.importance ?? 0.5;
    const importance = Number.isFinite(rawImportance) ? Math.min(1, Math.max(0, rawImportance)) : 0.5;
    const record: ScopedMemoryRecord = {
      id,
      scope: input.scope,
      projectId: access.projectId,
      ownerId: access.userId ?? access.agentId ?? 'system',
      ...(input.scope === 'agent' && access.agentId ? { agentId: access.agentId } : {}),
      content: input.content,
      tags: input.tags ? [...new Set(input.tags)] : [],
      importance,
      ...(input.metadata ? { metadata: deepClone(input.metadata) } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.records.delete(id);
    this.records.set(id, record);
    while (this.records.size > this.maxEntries) {
      const oldest = this.records.keys().next();
      if (oldest.done) break;
      this.records.delete(oldest.value);
    }
    return deepClone(record);
  }

  public async get(
    id: string,
    access: ScopedMemoryAccessContext,
  ): Promise<ScopedMemoryRecord | undefined> {
    const record = this.records.get(id);
    if (!record) return undefined;
    if (!canReadMemory(record, access)) {
      throw new AuthorizationError(`Memory record "${id}" is outside the caller's isolation scope.`, {
        memoryId: id,
        projectId: access.projectId,
      });
    }
    return deepClone(record);
  }

  public async update(
    id: string,
    patch: {
      readonly content?: string;
      readonly tags?: readonly string[];
      readonly importance?: number;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
    access: ScopedMemoryAccessContext,
  ): Promise<ScopedMemoryRecord> {
    const existing = this.records.get(id);
    if (!existing) {
      throw new OperationalError(`Memory record "${id}" does not exist.`, { code: 'MEMORY_NOT_FOUND' });
    }
    if (!canReadMemory(existing, access)) {
      throw new AuthorizationError(`Cannot update memory record "${id}" outside caller scope.`, {
        memoryId: id,
      });
    }
    if (patch.content !== undefined && !patch.content.trim()) {
      throw new ValidationError('Memory content must be non-empty.', { code: 'MEMORY_CONTENT_EMPTY' });
    }
    const updated: ScopedMemoryRecord = {
      ...existing,
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.tags !== undefined ? { tags: [...new Set(patch.tags)] } : {}),
      ...(patch.importance !== undefined
        ? {
            importance: Number.isFinite(patch.importance)
              ? Math.min(1, Math.max(0, patch.importance))
              : existing.importance,
          }
        : {}),
      ...(patch.metadata !== undefined ? { metadata: deepClone(patch.metadata) } : {}),
      updatedAt: createTimestamp(),
    };
    this.records.set(id, updated);
    return deepClone(updated);
  }

  public async delete(id: string, access: ScopedMemoryAccessContext): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing) return false;
    if (!canReadMemory(existing, access)) {
      throw new AuthorizationError(`Cannot delete memory record "${id}" outside caller scope.`, {
        memoryId: id,
      });
    }
    return this.records.delete(id);
  }

  public async search(
    query: ScopedMemoryQuery,
    access: ScopedMemoryAccessContext,
  ): Promise<readonly ScopedMemorySearchResult[]> {
    const scopeFilter = query.scopes ? new Set(query.scopes) : undefined;
    const tagFilter = query.tags && query.tags.length > 0 ? new Set(query.tags) : undefined;
    const queryTokens = query.text ? [...new Set(tokenize(query.text))] : [];
    const results: ScopedMemorySearchResult[] = [];

    for (const record of this.records.values()) {
      if (!canReadMemory(record, access)) continue;
      if (scopeFilter && !scopeFilter.has(record.scope)) continue;
      if (query.minImportance !== undefined && record.importance < query.minImportance) continue;
      if (tagFilter && !record.tags.some((t) => tagFilter.has(t))) continue;

      let lexicalScore = queryTokens.length === 0 ? 1 : 0;
      if (queryTokens.length > 0) {
        const hayTokens = new Set(tokenize(`${record.content} ${record.tags.join(' ')}`));
        let hits = 0;
        for (const qt of queryTokens) {
          if (hayTokens.has(qt)) hits += 1;
        }
        if (hits === 0) continue;
        lexicalScore = hits / queryTokens.length;
      }

      const score = Number((lexicalScore * 0.75 + record.importance * 0.25).toFixed(4));
      results.push({ record: deepClone(record), score });
    }

    results.sort(
      (a, b) =>
        b.score - a.score ||
        b.record.updatedAt.localeCompare(a.record.updatedAt),
    );
    const limit = query.limit !== undefined ? Math.max(0, query.limit) : results.length;
    return results.slice(0, limit);
  }
}

export type AgentArtifactData = string | Uint8Array;

export interface AgentArtifactRecord {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly mimeType: string;
  readonly projectId: string;
  readonly sessionId?: string;
  readonly ownerId: string;
  readonly sharedWithUser: boolean;
  readonly byteLength: number;
  readonly data: AgentArtifactData;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface AgentArtifactAccessContext {
  readonly projectId: string;
  readonly actorId: string;
}

const encoder = new TextEncoder();

function cloneArtifactData(data: AgentArtifactData): AgentArtifactData {
  return data instanceof Uint8Array ? new Uint8Array(data) : data;
}

function measureArtifactBytes(data: AgentArtifactData): number {
  return data instanceof Uint8Array ? data.byteLength : encoder.encode(data).byteLength;
}

function cloneArtifactRecord(record: AgentArtifactRecord): AgentArtifactRecord {
  return {
    ...record,
    data: cloneArtifactData(record.data),
    ...(record.metadata ? { metadata: deepClone(record.metadata) } : {}),
  };
}

function canAccessArtifact(record: AgentArtifactRecord, access: AgentArtifactAccessContext): boolean {
  if (record.projectId !== access.projectId) return false;
  return record.ownerId === access.actorId || record.sharedWithUser;
}

export interface AgentArtifactStore {
  readonly isDurableAcrossRestarts: boolean;
  create(input: {
    readonly id?: string;
    readonly name: string;
    readonly mimeType: string;
    readonly data: AgentArtifactData;
    readonly projectId: string;
    readonly sessionId?: string;
    readonly ownerId: string;
    readonly sharedWithUser?: boolean;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): Promise<AgentArtifactRecord>;
  update(
    id: string,
    input: {
      readonly data: AgentArtifactData;
      readonly mimeType?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
    access: AgentArtifactAccessContext,
  ): Promise<AgentArtifactRecord>;
  get(id: string, access: AgentArtifactAccessContext): Promise<AgentArtifactRecord | undefined>;
  getVersion(
    id: string,
    version: number,
    access: AgentArtifactAccessContext,
  ): Promise<AgentArtifactRecord | undefined>;
  listVersions(id: string, access: AgentArtifactAccessContext): Promise<readonly AgentArtifactRecord[]>;
  list(filter: {
    readonly projectId: string;
    readonly actorId: string;
    readonly sessionId?: string;
  }): Promise<readonly AgentArtifactRecord[]>;
  delete(id: string, access: AgentArtifactAccessContext): Promise<boolean>;
  cleanupSession(projectId: string, sessionId: string): Promise<number>;
}

/**
 * Versioned in-memory store for agent-produced artifacts (text and binary).
 * Separate from `@valdevra/execution`'s `ArtifactRegistry` for build bundles.
 */
export class InMemoryAgentArtifactStore implements AgentArtifactStore {
  public readonly isDurableAcrossRestarts = false;
  private readonly versions = new Map<string, AgentArtifactRecord[]>();
  private readonly maxArtifacts: number;
  private readonly maxVersionsPerArtifact: number;

  constructor(
    options: { readonly maxArtifacts?: number; readonly maxVersionsPerArtifact?: number } = {},
  ) {
    this.maxArtifacts =
      options.maxArtifacts !== undefined && Number.isFinite(options.maxArtifacts)
        ? Math.max(1, Math.floor(options.maxArtifacts))
        : 500;
    this.maxVersionsPerArtifact =
      options.maxVersionsPerArtifact !== undefined && Number.isFinite(options.maxVersionsPerArtifact)
        ? Math.max(1, Math.floor(options.maxVersionsPerArtifact))
        : 50;
  }

  public async create(input: {
    readonly id?: string;
    readonly name: string;
    readonly mimeType: string;
    readonly data: AgentArtifactData;
    readonly projectId: string;
    readonly sessionId?: string;
    readonly ownerId: string;
    readonly sharedWithUser?: boolean;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }): Promise<AgentArtifactRecord> {
    if (!input.name.trim()) {
      throw new ValidationError('Artifact name must be non-empty.', { code: 'ARTIFACT_NAME_EMPTY' });
    }
    const id = input.id ?? createId('art');
    if (this.versions.has(id)) {
      throw new ValidationError(`Agent artifact "${id}" already exists.`, {
        code: 'ARTIFACT_EXISTS',
      });
    }
    const record: AgentArtifactRecord = {
      id,
      version: 1,
      name: input.name.trim(),
      mimeType: input.mimeType,
      projectId: input.projectId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ownerId: input.ownerId,
      sharedWithUser: input.sharedWithUser ?? false,
      byteLength: measureArtifactBytes(input.data),
      data: cloneArtifactData(input.data),
      ...(input.metadata ? { metadata: deepClone(input.metadata) } : {}),
      createdAt: createTimestamp(),
    };
    this.versions.set(id, [record]);
    while (this.versions.size > this.maxArtifacts) {
      const oldest = this.versions.keys().next();
      if (oldest.done) break;
      this.versions.delete(oldest.value);
    }
    return cloneArtifactRecord(record);
  }

  public async update(
    id: string,
    input: {
      readonly data: AgentArtifactData;
      readonly mimeType?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
    access: AgentArtifactAccessContext,
  ): Promise<AgentArtifactRecord> {
    const history = this.versions.get(id);
    const latest = history?.at(-1);
    if (!history || !latest) {
      throw new OperationalError(`Agent artifact "${id}" does not exist.`, {
        code: 'ARTIFACT_NOT_FOUND',
      });
    }
    if (latest.projectId !== access.projectId || latest.ownerId !== access.actorId) {
      throw new AuthorizationError(`Only the owner can update artifact "${id}".`, {
        artifactId: id,
      });
    }
    const next: AgentArtifactRecord = {
      ...latest,
      version: latest.version + 1,
      mimeType: input.mimeType ?? latest.mimeType,
      byteLength: measureArtifactBytes(input.data),
      data: cloneArtifactData(input.data),
      ...(input.metadata !== undefined ? { metadata: deepClone(input.metadata) } : {}),
      createdAt: createTimestamp(),
    };
    history.push(next);
    if (history.length > this.maxVersionsPerArtifact) {
      history.splice(0, history.length - this.maxVersionsPerArtifact);
    }
    return cloneArtifactRecord(next);
  }

  public async get(
    id: string,
    access: AgentArtifactAccessContext,
  ): Promise<AgentArtifactRecord | undefined> {
    const latest = this.versions.get(id)?.at(-1);
    if (!latest) return undefined;
    if (!canAccessArtifact(latest, access)) {
      throw new AuthorizationError(`Artifact "${id}" is outside access boundary.`, {
        artifactId: id,
      });
    }
    return cloneArtifactRecord(latest);
  }

  public async getVersion(
    id: string,
    version: number,
    access: AgentArtifactAccessContext,
  ): Promise<AgentArtifactRecord | undefined> {
    const history = this.versions.get(id);
    const latest = history?.at(-1);
    if (!history || !latest) return undefined;
    if (!canAccessArtifact(latest, access)) {
      throw new AuthorizationError(`Artifact "${id}" is outside access boundary.`, {
        artifactId: id,
      });
    }
    const found = history.find((v) => v.version === version);
    return found ? cloneArtifactRecord(found) : undefined;
  }

  public async listVersions(
    id: string,
    access: AgentArtifactAccessContext,
  ): Promise<readonly AgentArtifactRecord[]> {
    const history = this.versions.get(id);
    const latest = history?.at(-1);
    if (!history || !latest) return [];
    if (!canAccessArtifact(latest, access)) {
      throw new AuthorizationError(`Artifact "${id}" is outside access boundary.`, {
        artifactId: id,
      });
    }
    return history.map(cloneArtifactRecord);
  }

  public async list(filter: {
    readonly projectId: string;
    readonly actorId: string;
    readonly sessionId?: string;
  }): Promise<readonly AgentArtifactRecord[]> {
    const out: AgentArtifactRecord[] = [];
    for (const history of this.versions.values()) {
      const latest = history.at(-1);
      if (!latest) continue;
      if (!canAccessArtifact(latest, filter)) continue;
      if (filter.sessionId !== undefined && latest.sessionId !== filter.sessionId) continue;
      out.push(cloneArtifactRecord(latest));
    }
    return out;
  }

  public async delete(id: string, access: AgentArtifactAccessContext): Promise<boolean> {
    const latest = this.versions.get(id)?.at(-1);
    if (!latest) return false;
    if (latest.projectId !== access.projectId || latest.ownerId !== access.actorId) {
      throw new AuthorizationError(`Only the owner can delete artifact "${id}".`, {
        artifactId: id,
      });
    }
    return this.versions.delete(id);
  }

  public async cleanupSession(projectId: string, sessionId: string): Promise<number> {
    let removed = 0;
    for (const [id, history] of this.versions.entries()) {
      const latest = history.at(-1);
      if (latest && latest.projectId === projectId && latest.sessionId === sessionId) {
        this.versions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }
}
