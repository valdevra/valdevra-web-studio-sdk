import { createId, createTimestamp, deepClone, isForbiddenKey } from '@valdevra/utilities';
import { OperationalError, ValidationError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';

export type DatabaseScope = 'platform' | 'project' | 'module' | 'external';

export interface TransactionCapabilities {
  readonly supportsTransactions: boolean;
  readonly isolationModel: 'acid' | 'atomic-snapshot' | 'none';
  readonly notes: string;
}

export interface HealthCheckResult {
  readonly healthy: boolean;
  readonly adapter: string;
  readonly scope: DatabaseScope;
  readonly latencyMs: number;
  readonly details?: string;
}

export interface CollectionSchemaInfo {
  readonly name: string;
  readonly recordCount: number;
  readonly fields: readonly string[];
}

export interface QueryFilter<TRecord extends Record<string, unknown> = Record<string, unknown>> {
  readonly collection: string;
  readonly where?: Partial<TRecord>;
  readonly limit?: number;
}

export interface DatabaseRecord extends Record<string, unknown> {
  readonly id: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface DatabaseSession {
  insert<TRecord extends Record<string, unknown>>(
    collection: string,
    record: TRecord,
  ): Promise<TRecord & DatabaseRecord>;
  find<TRecord extends DatabaseRecord>(
    query: QueryFilter<TRecord>,
  ): Promise<readonly TRecord[]>;
  findById<TRecord extends DatabaseRecord>(
    collection: string,
    id: string,
  ): Promise<TRecord | undefined>;
  updateById<TRecord extends DatabaseRecord>(
    collection: string,
    id: string,
    patch: Partial<TRecord>,
  ): Promise<TRecord | undefined>;
  deleteById(collection: string, id: string): Promise<boolean>;
}

export interface DatabaseAdapter extends DatabaseSession {
  readonly name: string;
  readonly kind: 'relational' | 'document' | 'in-memory';
  readonly scope: DatabaseScope;
  readonly transactionCapabilities: TransactionCapabilities;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): boolean;
  healthCheck(): Promise<HealthCheckResult>;
  listCollections(): Promise<readonly string[]>;
  inspectSchema(): Promise<readonly CollectionSchemaInfo[]>;
  runInTransaction<T>(
    operation: (session: DatabaseSession) => Promise<T>,
  ): Promise<T>;
}

export interface InMemoryDatabaseOptions {
  readonly scope?: DatabaseScope;
  readonly authorization?: AuthorizationEngine;
  readonly principal?: SecurityPrincipal;
  readonly projectId?: string;
}

export class InMemoryDatabaseAdapter implements DatabaseAdapter {
  public readonly name = 'in-memory-document-store';
  public readonly kind = 'in-memory' as const;
  public readonly scope: DatabaseScope;
  public readonly transactionCapabilities: TransactionCapabilities = {
    supportsTransactions: true,
    isolationModel: 'atomic-snapshot',
    notes:
      'Provides single-process in-memory snapshot rollback on failure; does not guarantee multi-node SQL ACID isolation.',
  };

  private connected = false;
  private collections = new Map<string, Map<string, DatabaseRecord>>();
  private txChain: Promise<void> = Promise.resolve();
  private readonly authorization: AuthorizationEngine | undefined;
  private readonly principal: SecurityPrincipal | undefined;
  private readonly projectId: string | undefined;

  constructor(options: InMemoryDatabaseOptions = {}) {
    this.scope = options.scope ?? (options.projectId ? 'project' : 'platform');
    this.authorization = options.authorization;
    this.principal = options.principal;
    this.projectId = options.projectId;
  }

  public async connect(): Promise<void> {
    this.connected = true;
  }

  public async disconnect(): Promise<void> {
    this.connected = false;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public async healthCheck(): Promise<HealthCheckResult> {
    const start = performance.now();
    const healthy = this.connected;
    return {
      healthy,
      adapter: this.name,
      scope: this.scope,
      latencyMs: Number((performance.now() - start).toFixed(3)),
      details: healthy ? 'Connected and ready.' : 'Adapter is disconnected.',
    };
  }

  public async listCollections(): Promise<readonly string[]> {
    this.assertReady('read', '*');
    return [...this.collections.keys()].sort();
  }

  public async inspectSchema(): Promise<readonly CollectionSchemaInfo[]> {
    this.assertReady('read', '*');
    const info: CollectionSchemaInfo[] = [];
    for (const [name, col] of this.collections.entries()) {
      const fields = new Set<string>();
      for (const rec of col.values()) {
        for (const key of Object.keys(rec)) {
          fields.add(key);
        }
      }
      info.push({
        name,
        recordCount: col.size,
        fields: [...fields].sort(),
      });
    }
    return info.sort((a, b) => a.name.localeCompare(b.name));
  }

  public async insert<TRecord extends Record<string, unknown>>(
    collection: string,
    record: TRecord,
  ): Promise<TRecord & DatabaseRecord> {
    this.assertReady('write', collection);
    const col = this.ensureCollection(collection);
    const now = createTimestamp();
    const id = typeof record['id'] === 'string' && record['id'] ? record['id'] : createId('rec');
    if (col.has(id)) {
      throw new ValidationError(`Duplicate record id "${id}" in collection "${collection}".`, {
        code: 'DUPLICATE_RECORD',
      });
    }
    const sanitized = stripForbiddenKeys(record);
    const stored = deepClone({
      ...sanitized,
      id,
      createdAt: now,
      updatedAt: now,
    }) as unknown as TRecord & DatabaseRecord;
    col.set(id, stored);
    return deepClone(stored);
  }

  public async find<TRecord extends DatabaseRecord>(
    query: QueryFilter<TRecord>,
  ): Promise<readonly TRecord[]> {
    this.assertReady('read', query.collection);
    if (query.limit !== undefined && query.limit <= 0) return [];
    const col = this.collections.get(query.collection);
    if (!col) return [];

    const results: TRecord[] = [];
    for (const item of col.values()) {
      if (query.where) {
        let matches = true;
        for (const [k, v] of Object.entries(query.where)) {
          if (isForbiddenKey(k) || !Object.prototype.hasOwnProperty.call(item, k) || item[k] !== v) {
            matches = false;
            break;
          }
        }
        if (!matches) continue;
      }
      results.push(deepClone(item as TRecord));
      if (query.limit !== undefined && results.length >= query.limit) {
        break;
      }
    }
    return results;
  }

  public async findById<TRecord extends DatabaseRecord>(
    collection: string,
    id: string,
  ): Promise<TRecord | undefined> {
    this.assertReady('read', collection);
    const found = this.collections.get(collection)?.get(id);
    return found ? deepClone(found as TRecord) : undefined;
  }

  public async updateById<TRecord extends DatabaseRecord>(
    collection: string,
    id: string,
    patch: Partial<TRecord>,
  ): Promise<TRecord | undefined> {
    this.assertReady('write', collection);
    const col = this.collections.get(collection);
    const existing = col?.get(id);
    if (!col || !existing) return undefined;
    const sanitizedPatch = stripForbiddenKeys(patch as Record<string, unknown>);
    const updated = deepClone({
      ...existing,
      ...sanitizedPatch,
      id,
      updatedAt: createTimestamp(),
    }) as unknown as TRecord & DatabaseRecord;
    col.set(id, updated);
    return deepClone(updated);
  }

  public async deleteById(collection: string, id: string): Promise<boolean> {
    this.assertReady('write', collection);
    const col = this.collections.get(collection);
    if (!col) return false;
    return col.delete(id);
  }

  public async runInTransaction<T>(
    operation: (session: DatabaseSession) => Promise<T>,
  ): Promise<T> {
    this.assertReady('write', '*');
    const previous = this.txChain;
    let release!: () => void;
    this.txChain = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      this.assertReady('write', '*');
      const snapshot = new Map<string, Map<string, DatabaseRecord>>();
      for (const [colName, col] of this.collections.entries()) {
        const clonedCol = new Map<string, DatabaseRecord>();
        for (const [id, rec] of col.entries()) {
          clonedCol.set(id, deepClone(rec));
        }
        snapshot.set(colName, clonedCol);
      }

      try {
        return await operation(this);
      } catch (error) {
        this.collections = snapshot;
        throw error;
      }
    } finally {
      release();
    }
  }

  private ensureCollection(name: string): Map<string, DatabaseRecord> {
    if (!name.trim()) {
      throw new ValidationError('Collection name must be non-empty.', {
        code: 'INVALID_COLLECTION_NAME',
      });
    }
    let col = this.collections.get(name);
    if (!col) {
      col = new Map();
      this.collections.set(name, col);
    }
    return col;
  }

  private assertReady(action: 'read' | 'write', collection: string): void {
    if (!this.connected) {
      throw new OperationalError('DatabaseAdapter must be connected before executing queries.', {
        code: 'DATABASE_NOT_CONNECTED',
      });
    }
    if (!this.authorization) return;
    if (!this.principal) {
      throw new AuthorizationError(
        `Database operation "${action}" on "${collection}" requires a SecurityPrincipal.`,
        { collection },
      );
    }
    this.authorization.authorizeOrThrow({
      principal: this.principal,
      scope: 'database',
      action,
      resourceId: collection,
      ...(this.projectId !== undefined ? { projectId: this.projectId } : {}),
    });
  }
}

function stripForbiddenKeys(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (!isForbiddenKey(key)) {
      out[key] = value;
    }
  }
  return out;
}
