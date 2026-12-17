import { compareSemVer, parseSemVer, createTimestamp } from '@valdevra/utilities';
import { OperationalError, ValidationError } from '@valdevra/core';
import type { DatabaseAdapter, DatabaseRecord } from './database.ts';

export interface MigrationDefinition {
  readonly version: string;
  readonly description: string;
  readonly destructive?: boolean;
  readonly destructiveReason?: string;
  up(db: DatabaseAdapter): Promise<void>;
  down?(db: DatabaseAdapter): Promise<void>;
}

export interface AppliedMigrationRecord extends DatabaseRecord {
  readonly version: string;
  readonly description: string;
  readonly destructive: boolean;
  readonly appliedAt: string;
}

export interface MigrationPlan {
  readonly pendingVersions: readonly string[];
  readonly destructiveWarnings: readonly { readonly version: string; readonly reason: string }[];
  readonly supportsTransactions: boolean;
}

const MIGRATION_COLLECTION = '__valdevra_migrations';

export class MigrationRunner {
  private readonly db: DatabaseAdapter;
  private readonly migrations = new Map<string, MigrationDefinition>();

  constructor(db: DatabaseAdapter, migrations: readonly MigrationDefinition[] = []) {
    this.db = db;
    for (const m of migrations) {
      this.register(m);
    }
  }

  public register(migration: MigrationDefinition): void {
    const parsed = parseSemVer(migration.version);
    if (!parsed.ok) {
      throw new ValidationError(`Invalid migration SemVer version: "${migration.version}"`, {
        code: 'INVALID_MIGRATION_VERSION',
      });
    }
    this.migrations.set(migration.version, migration);
  }

  public async getApplied(): Promise<readonly AppliedMigrationRecord[]> {
    const rows = await this.db.find<AppliedMigrationRecord>({
      collection: MIGRATION_COLLECTION,
    });
    return [...rows].sort((a, b) => compareVersions(a.version, b.version));
  }

  public async getPending(): Promise<readonly MigrationDefinition[]> {
    const applied = await this.getApplied();
    const appliedVersions = new Set(applied.map((r) => r.version));
    return [...this.migrations.values()]
      .filter((m) => !appliedVersions.has(m.version))
      .sort((a, b) => compareVersions(a.version, b.version));
  }

  public async planPending(): Promise<MigrationPlan> {
    const pending = await this.getPending();
    const destructiveWarnings = pending
      .filter((m) => m.destructive)
      .map((m) => ({
        version: m.version,
        reason: m.destructiveReason ?? 'Migration marked as destructive operation.',
      }));
    return {
      pendingVersions: pending.map((m) => m.version),
      destructiveWarnings,
      supportsTransactions: this.db.transactionCapabilities.supportsTransactions,
    };
  }

  public async applyPending(
    options: { readonly allowDestructive?: boolean } = {},
  ): Promise<readonly string[]> {
    const pending = await this.getPending();
    if (!options.allowDestructive) {
      const blocking = pending.find((m) => m.destructive);
      if (blocking) {
        throw new OperationalError(
          `Destructive migration "${blocking.version}" requires allowDestructive: true (${blocking.destructiveReason ?? blocking.description}).`,
          { code: 'DESTRUCTIVE_MIGRATION_BLOCKED', metadata: { version: blocking.version } },
        );
      }
    }

    const appliedNow: string[] = [];

    for (const migration of pending) {
      await this.db.runInTransaction(async () => {
        await migration.up(this.db);
        await this.db.insert(MIGRATION_COLLECTION, {
          id: `mig_${migration.version}`,
          version: migration.version,
          description: migration.description,
          destructive: migration.destructive ?? false,
          appliedAt: createTimestamp(),
        });
      });
      appliedNow.push(migration.version);
    }

    return appliedNow;
  }

  public async rollbackLast(): Promise<string | undefined> {
    const applied = await this.getApplied();
    const latest = applied[applied.length - 1];
    if (!latest) return undefined;

    const definition = this.migrations.get(latest.version);
    if (!definition || !definition.down) {
      throw new OperationalError(
        `Migration "${latest.version}" does not define a rollback ("down") handler.`,
        { code: 'MIGRATION_ROLLBACK_UNSUPPORTED', metadata: { version: latest.version } },
      );
    }

    await this.db.runInTransaction(async () => {
      await definition.down!(this.db);
      await this.db.deleteById(MIGRATION_COLLECTION, latest.id);
    });

    return latest.version;
  }
}

function compareVersions(a: string, b: string): number {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (!pa.ok || !pb.ok) return a.localeCompare(b);
  return compareSemVer(pa.value, pb.value);
}
