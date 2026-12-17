import {
  createId,
  createTimestamp,
  deepClone,
  measureExecution,
  retryWithBackoff,
  withTimeout,
  type CancellationToken,
} from '@valdevra/utilities';
import { OperationalError, normalizeError } from '@valdevra/core';
import type { EventBus } from '@valdevra/events';

export interface WorkflowContext<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly runId: string;
  readonly workflowId: string;
  readonly state: TState;
  readonly token: CancellationToken | undefined;
}

export interface WorkflowTaskStep<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly kind: 'task';
  readonly id: string;
  readonly name: string;
  readonly when?: (state: Readonly<TState>) => boolean;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly timeoutMs?: number;
  run(ctx: WorkflowContext<TState>): Promise<void> | void;
}

export interface WorkflowParallelStep<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly kind: 'parallel';
  readonly id: string;
  readonly name: string;
  readonly when?: (state: Readonly<TState>) => boolean;
  readonly branches: readonly WorkflowTaskStep<TState>[];
}

export type WorkflowStep<TState extends Record<string, unknown> = Record<string, unknown>> =
  | WorkflowTaskStep<TState>
  | WorkflowParallelStep<TState>;

export interface WorkflowDefinition<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly name: string;
  readonly steps: readonly WorkflowStep<TState>[];
}

export interface WorkflowCheckpoint<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly runId: string;
  readonly workflowId: string;
  readonly completedStepIds: readonly string[];
  readonly state: TState;
  readonly updatedAt: string;
}

export interface WorkflowCheckpointStore<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly isDurableAcrossRestarts: boolean;
  save(checkpoint: WorkflowCheckpoint<TState>): Promise<void>;
  load(runId: string): Promise<WorkflowCheckpoint<TState> | undefined>;
  list?(workflowId?: string): Promise<readonly WorkflowCheckpoint<TState>[]>;
  delete?(runId: string): Promise<boolean>;
}

/**
 * Single-process in-memory checkpoint store.
 * Not persistent across process restarts; use DatabaseCheckpointStore with a persistent DatabaseAdapter for durable restarts.
 */
export class InMemoryCheckpointStore<TState extends Record<string, unknown> = Record<string, unknown>>
  implements WorkflowCheckpointStore<TState>
{
  public readonly isDurableAcrossRestarts = false;
  private readonly store = new Map<string, WorkflowCheckpoint<TState>>();

  public async save(checkpoint: WorkflowCheckpoint<TState>): Promise<void> {
    this.store.set(checkpoint.runId, deepClone(checkpoint));
  }

  public async load(runId: string): Promise<WorkflowCheckpoint<TState> | undefined> {
    const found = this.store.get(runId);
    return found ? deepClone(found) : undefined;
  }

  public async list(workflowId?: string): Promise<readonly WorkflowCheckpoint<TState>[]> {
    return [...this.store.values()]
      .filter((cp) => !workflowId || cp.workflowId === workflowId)
      .map((cp) => deepClone(cp));
  }

  public async delete(runId: string): Promise<boolean> {
    return this.store.delete(runId);
  }
}

/**
 * Minimal structural contract satisfied by @valdevra/infrastructure DatabaseAdapter
 * without adding a hard runtime dependency edge.
 */
export interface CheckpointDatabasePort {
  readonly kind: string;
  isConnected(): boolean;
  insert<TRecord extends Record<string, unknown>>(
    collection: string,
    record: TRecord,
  ): Promise<TRecord & { readonly id: string }>;
  findById<TRecord extends { readonly id: string }>(
    collection: string,
    id: string,
  ): Promise<TRecord | undefined>;
  updateById<TRecord extends { readonly id: string }>(
    collection: string,
    id: string,
    patch: Partial<TRecord>,
  ): Promise<TRecord | undefined>;
  find?<TRecord extends { readonly id: string }>(query: {
    readonly collection: string;
    readonly where?: Partial<TRecord>;
    readonly limit?: number;
  }): Promise<readonly TRecord[]>;
  deleteById?(collection: string, id: string): Promise<boolean>;
}

interface StoredCheckpointRow extends Record<string, unknown> {
  readonly id: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly completedStepIds: readonly string[];
  readonly state: Record<string, unknown>;
  readonly updatedAt: string;
}

/**
 * Database-backed checkpoint store. Reports `isDurableAcrossRestarts = true`
 * only when the underlying database adapter is not an `in-memory` adapter.
 */
export class DatabaseCheckpointStore<TState extends Record<string, unknown> = Record<string, unknown>>
  implements WorkflowCheckpointStore<TState>
{
  private readonly db: CheckpointDatabasePort;
  private readonly collection: string;
  public readonly isDurableAcrossRestarts: boolean;

  constructor(
    db: CheckpointDatabasePort,
    options: { readonly collection?: string } = {},
  ) {
    this.db = db;
    this.collection = options.collection ?? '__valdevra_workflow_checkpoints';
    this.isDurableAcrossRestarts = db.kind !== 'in-memory';
  }

  public async save(checkpoint: WorkflowCheckpoint<TState>): Promise<void> {
    const existing = await this.db.findById<StoredCheckpointRow>(this.collection, checkpoint.runId);
    if (existing) {
      await this.db.updateById<StoredCheckpointRow>(this.collection, checkpoint.runId, {
        workflowId: checkpoint.workflowId,
        completedStepIds: [...checkpoint.completedStepIds],
        state: deepClone(checkpoint.state),
        updatedAt: checkpoint.updatedAt,
      });
    } else {
      await this.db.insert(this.collection, {
        id: checkpoint.runId,
        runId: checkpoint.runId,
        workflowId: checkpoint.workflowId,
        completedStepIds: [...checkpoint.completedStepIds],
        state: deepClone(checkpoint.state),
        updatedAt: checkpoint.updatedAt,
      });
    }
  }

  public async load(runId: string): Promise<WorkflowCheckpoint<TState> | undefined> {
    const row = await this.db.findById<StoredCheckpointRow>(this.collection, runId);
    if (!row) return undefined;
    return {
      runId: row.runId,
      workflowId: row.workflowId,
      completedStepIds: [...row.completedStepIds],
      state: deepClone(row.state) as TState,
      updatedAt: row.updatedAt,
    };
  }

  public async list(workflowId?: string): Promise<readonly WorkflowCheckpoint<TState>[]> {
    if (!this.db.find) {
      throw new OperationalError('Underlying database port does not support listing checkpoints.', {
        code: 'WORKFLOW_CHECKPOINT_LIST_UNSUPPORTED',
      });
    }
    const rows = await this.db.find<StoredCheckpointRow>({
      collection: this.collection,
      ...(workflowId ? { where: { workflowId } } : {}),
    });
    return rows.map((row) => ({
      runId: row.runId,
      workflowId: row.workflowId,
      completedStepIds: [...row.completedStepIds],
      state: deepClone(row.state) as TState,
      updatedAt: row.updatedAt,
    }));
  }

  public async delete(runId: string): Promise<boolean> {
    if (!this.db.deleteById) {
      throw new OperationalError('Underlying database port does not support deleting checkpoints.', {
        code: 'WORKFLOW_CHECKPOINT_DELETE_UNSUPPORTED',
      });
    }
    return this.db.deleteById(this.collection, runId);
  }
}

export interface WorkflowStepOutcome {
  readonly stepId: string;
  readonly status: 'completed' | 'skipped' | 'failed';
  readonly durationMs: number;
  readonly error?: ReturnType<OperationalError['toJSON']>;
}

export interface WorkflowRunResult<TState extends Record<string, unknown> = Record<string, unknown>> {
  readonly runId: string;
  readonly workflowId: string;
  readonly status: 'completed' | 'failed' | 'cancelled';
  readonly state: TState;
  readonly stepOutcomes: readonly WorkflowStepOutcome[];
  readonly durationMs: number;
  readonly deduplicatedByIdempotencyKey: boolean;
  readonly resumedFromCheckpoint: boolean;
}

export class WorkflowEngine<TState extends Record<string, unknown> = Record<string, unknown>> {
  private readonly checkpoints: WorkflowCheckpointStore<TState>;
  private readonly idempotencyCache = new Map<string, WorkflowRunResult<TState>>();
  private readonly inFlightIdempotency = new Map<string, Promise<WorkflowRunResult<TState>>>();
  private readonly runs = new Map<string, WorkflowRunResult<TState>>();
  private readonly maxRunHistory: number;
  private readonly events: EventBus | undefined;

  constructor(options: {
    readonly checkpointStore?: WorkflowCheckpointStore<TState>;
    readonly events?: EventBus;
    readonly maxRunHistory?: number;
  } = {}) {
    this.checkpoints = options.checkpointStore ?? new InMemoryCheckpointStore<TState>();
    this.events = options.events;
    this.maxRunHistory = options.maxRunHistory ?? 200;
  }

  public getCheckpointStore(): WorkflowCheckpointStore<TState> {
    return this.checkpoints;
  }

  public getRun(runId: string): WorkflowRunResult<TState> | undefined {
    const found = this.runs.get(runId);
    return found ? deepClone(found) : undefined;
  }

  public listRuns(workflowId?: string): readonly WorkflowRunResult<TState>[] {
    return [...this.runs.values()]
      .filter((run) => !workflowId || run.workflowId === workflowId)
      .map((run) => deepClone(run));
  }

  public async resume(
    definition: WorkflowDefinition<TState>,
    runId: string,
    options: { readonly token?: CancellationToken } = {},
  ): Promise<WorkflowRunResult<TState>> {
    const existing = await this.checkpoints.load(runId);
    if (!existing) {
      throw new OperationalError(`No checkpoint found for workflow run "${runId}".`, {
        code: 'WORKFLOW_CHECKPOINT_NOT_FOUND',
        metadata: { runId, workflowId: definition.id },
      });
    }
    if (existing.workflowId !== definition.id) {
      throw new OperationalError(
        `Checkpoint "${runId}" belongs to workflow "${existing.workflowId}", not "${definition.id}".`,
        {
          code: 'WORKFLOW_CHECKPOINT_MISMATCH',
          metadata: {
            runId,
            expectedWorkflowId: definition.id,
            actualWorkflowId: existing.workflowId,
          },
        },
      );
    }
    return this.run(definition, existing.state, {
      runId,
      ...(options.token ? { token: options.token } : {}),
    });
  }

  public async run(
    definition: WorkflowDefinition<TState>,
    initialState: TState,
    options: {
      readonly runId?: string;
      readonly idempotencyKey?: string;
      readonly token?: CancellationToken;
    } = {},
  ): Promise<WorkflowRunResult<TState>> {
    const scopedIdemKey = options.idempotencyKey
      ? `${definition.id}:${options.idempotencyKey}`
      : undefined;

    if (scopedIdemKey && this.idempotencyCache.has(scopedIdemKey)) {
      const cached = deepClone(this.idempotencyCache.get(scopedIdemKey)!);
      return { ...cached, deduplicatedByIdempotencyKey: true };
    }

    if (scopedIdemKey && this.inFlightIdempotency.has(scopedIdemKey)) {
      const inFlightResult = await this.inFlightIdempotency.get(scopedIdemKey)!;
      return { ...deepClone(inFlightResult), deduplicatedByIdempotencyKey: true };
    }

    const runPromise = this.executeRun(definition, initialState, options, scopedIdemKey);
    if (scopedIdemKey) {
      this.inFlightIdempotency.set(scopedIdemKey, runPromise);
    }
    try {
      return await runPromise;
    } finally {
      if (scopedIdemKey && this.inFlightIdempotency.get(scopedIdemKey) === runPromise) {
        this.inFlightIdempotency.delete(scopedIdemKey);
      }
    }
  }

  private async executeRun(
    definition: WorkflowDefinition<TState>,
    initialState: TState,
    options: {
      readonly runId?: string;
      readonly idempotencyKey?: string;
      readonly token?: CancellationToken;
    },
    scopedIdemKey: string | undefined,
  ): Promise<WorkflowRunResult<TState>> {
    const runId = options.runId ?? createId('wfr');
    const existingCheckpoint = await this.checkpoints.load(runId);
    if (existingCheckpoint && existingCheckpoint.workflowId !== definition.id) {
      throw new OperationalError(
        `Checkpoint "${runId}" belongs to workflow "${existingCheckpoint.workflowId}", not "${definition.id}".`,
        {
          code: 'WORKFLOW_CHECKPOINT_MISMATCH',
          metadata: {
            runId,
            expectedWorkflowId: definition.id,
            actualWorkflowId: existingCheckpoint.workflowId,
          },
        },
      );
    }
    const resumedFromCheckpoint = Boolean(existingCheckpoint);
    const state = existingCheckpoint ? deepClone(existingCheckpoint.state) : deepClone(initialState);
    const completedSet = new Set<string>(existingCheckpoint?.completedStepIds ?? []);
    const outcomes: WorkflowStepOutcome[] = [];
    let finalStatus: 'completed' | 'failed' | 'cancelled' = 'completed';

    await this.events?.emit(
      'workflow:started',
      {
        runId,
        workflowId: definition.id,
        resumedFromCheckpoint,
      },
      { source: '@valdevra/workflows' },
    );

    const total = await measureExecution(async () => {
      for (const step of definition.steps) {
        if (options.token?.isCancelled) {
          finalStatus = 'cancelled';
          break;
        }

        if (completedSet.has(step.id)) {
          outcomes.push({ stepId: step.id, status: 'skipped', durationMs: 0 });
          continue;
        }

        if (step.when && !step.when(state)) {
          outcomes.push({ stepId: step.id, status: 'skipped', durationMs: 0 });
          continue;
        }

        if (step.kind === 'parallel') {
          const stepRun = await measureExecution(async () => {
            try {
              await Promise.all(
                step.branches
                  .filter((branch) => !branch.when || branch.when(state))
                  .map((branch) => this.executeTask(branch, { runId, workflowId: definition.id, state, token: options.token })),
              );
              return { ok: true as const };
            } catch (error) {
              return { ok: false as const, error: normalizeError(error, 'WORKFLOW_PARALLEL_FAILED') };
            }
          });

          if (!stepRun.result.ok) {
            finalStatus = options.token?.isCancelled ? 'cancelled' : 'failed';
            outcomes.push({
              stepId: step.id,
              status: 'failed',
              durationMs: stepRun.durationMs,
              error: stepRun.result.error.toJSON(),
            });
            break;
          }

          completedSet.add(step.id);
          outcomes.push({ stepId: step.id, status: 'completed', durationMs: stepRun.durationMs });
        } else {
          const stepRun = await measureExecution(async () => {
            try {
              await this.executeTask(step, { runId, workflowId: definition.id, state, token: options.token });
              return { ok: true as const };
            } catch (error) {
              return { ok: false as const, error: normalizeError(error, 'WORKFLOW_STEP_FAILED') };
            }
          });

          if (!stepRun.result.ok) {
            finalStatus = options.token?.isCancelled ? 'cancelled' : 'failed';
            outcomes.push({
              stepId: step.id,
              status: 'failed',
              durationMs: stepRun.durationMs,
              error: stepRun.result.error.toJSON(),
            });
            break;
          }

          completedSet.add(step.id);
          outcomes.push({ stepId: step.id, status: 'completed', durationMs: stepRun.durationMs });
        }

        await this.checkpoints.save({
          runId,
          workflowId: definition.id,
          completedStepIds: [...completedSet],
          state,
          updatedAt: createTimestamp(),
        });
      }
    });

    const result: WorkflowRunResult<TState> = {
      runId,
      workflowId: definition.id,
      status: finalStatus,
      state,
      stepOutcomes: outcomes,
      durationMs: total.durationMs,
      deduplicatedByIdempotencyKey: false,
      resumedFromCheckpoint,
    };

    this.runs.delete(runId);
    this.runs.set(runId, deepClone(result));
    while (this.runs.size > this.maxRunHistory) {
      const oldest = this.runs.keys().next();
      if (oldest.done) break;
      this.runs.delete(oldest.value);
    }

    if (scopedIdemKey && finalStatus === 'completed') {
      this.idempotencyCache.delete(scopedIdemKey);
      this.idempotencyCache.set(scopedIdemKey, deepClone(result));
      while (this.idempotencyCache.size > this.maxRunHistory) {
        const oldest = this.idempotencyCache.keys().next();
        if (oldest.done) break;
        this.idempotencyCache.delete(oldest.value);
      }
    }

    await this.events?.emit(
      'workflow:finished',
      {
        runId,
        workflowId: definition.id,
        status: finalStatus,
      },
      { source: '@valdevra/workflows' },
    );

    return result;
  }

  private async executeTask(
    step: WorkflowTaskStep<TState>,
    ctx: WorkflowContext<TState>,
  ): Promise<void> {
    const maxAttempts = step.maxAttempts ?? 1;
    await retryWithBackoff(
      async () => {
        ctx.token?.throwIfCancelled();
        const op = Promise.resolve(step.run(ctx));
        if (step.timeoutMs !== undefined) {
          await withTimeout(op, step.timeoutMs, `Workflow step "${step.id}"`);
        } else {
          await op;
        }
      },
      {
        maxAttempts,
        initialDelayMs: step.retryDelayMs ?? 15,
        ...(ctx.token ? { token: ctx.token } : {}),
      },
    );
  }
}
