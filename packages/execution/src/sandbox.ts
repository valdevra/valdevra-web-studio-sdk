import {
  createId,
  createTimestamp,
  measureExecution,
  withTimeout,
  type CancellationToken,
} from '@valdevra/utilities';
import { OperationalError, ValidationError, normalizeError } from '@valdevra/core';
import type { AuthorizationEngine, SecurityPrincipal } from '@valdevra/security';

export interface SandboxIsolationContract {
  readonly model: 'in-process-capability-gate' | 'worker-isolate' | 'container';
  readonly enforcesTimeout: boolean;
  readonly enforcesProjectBoundary: boolean;
  readonly enforcesOutputCeiling: boolean;
  readonly osLevelIsolation: boolean;
  readonly disclosure: string;
}

export interface SandboxPolicy {
  readonly projectId: string;
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly allowedPermissions: readonly string[];
  readonly allowNetwork: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly token?: CancellationToken;
}

export interface SandboxTaskContext {
  readonly scopedPrincipal: SecurityPrincipal;
  readonly env: Readonly<Record<string, string>>;
  readonly token: CancellationToken | undefined;
}

export type SandboxTask<TOutput = unknown> = (
  scopedPrincipal: SecurityPrincipal,
  context: SandboxTaskContext,
) => Promise<TOutput> | TOutput;

export interface SandboxProvider {
  readonly id: string;
  readonly contract: SandboxIsolationContract;
  execute<TOutput = unknown>(
    policy: SandboxPolicy,
    context: SandboxTaskContext,
    task: SandboxTask<TOutput>,
  ): Promise<TOutput>;
}

export interface SandboxExecutionHistoryEntry {
  readonly id: string;
  readonly projectId: string;
  readonly actorId: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly outputBytes: number;
  readonly executedAt: string;
  readonly errorCode?: string;
}

export interface SandboxExecutionReport<TOutput = unknown> {
  readonly ok: boolean;
  readonly projectId: string;
  readonly durationMs: number;
  readonly contract: SandboxIsolationContract;
  readonly executedAt: string;
  readonly outputBytes: number;
  readonly output?: TOutput;
  readonly error?: ReturnType<OperationalError['toJSON']>;
}

const DEFAULT_IN_PROCESS_CONTRACT: SandboxIsolationContract = {
  model: 'in-process-capability-gate',
  enforcesTimeout: true,
  enforcesProjectBoundary: true,
  enforcesOutputCeiling: true,
  osLevelIsolation: false,
  disclosure:
    'In-process sandbox enforces project-scoped RBAC permissions, execution timeouts, cancellation tokens, and output byte ceilings. OS/VM hypervisor isolation requires an external container or worker driver.',
};

const DEFAULT_MAX_HISTORY = 100;
const textEncoder = new TextEncoder();

export class SandboxManager {
  public readonly contract: SandboxIsolationContract;
  private readonly authorization: AuthorizationEngine;
  private readonly provider: SandboxProvider | undefined;
  private readonly maxHistoryEntries: number;
  private readonly history: SandboxExecutionHistoryEntry[] = [];

  constructor(
    authorization: AuthorizationEngine,
    options: { readonly provider?: SandboxProvider; readonly maxHistoryEntries?: number } = {},
  ) {
    this.authorization = authorization;
    this.provider = options.provider;
    this.contract = options.provider?.contract ?? DEFAULT_IN_PROCESS_CONTRACT;
    this.maxHistoryEntries = Math.max(1, options.maxHistoryEntries ?? DEFAULT_MAX_HISTORY);
  }

  public createScopedPrincipal(policy: SandboxPolicy, sandboxId: string): SecurityPrincipal {
    return Object.freeze({
      id: `sandbox:${sandboxId}`,
      kind: 'plugin' as const,
      roles: Object.freeze(['plugin-sandbox']),
      explicitPermissions: Object.freeze(policy.allowedPermissions.filter((p) => !p.includes('*'))),
      projectScopes: Object.freeze([policy.projectId]),
    });
  }

  public getHistory(projectId?: string): readonly SandboxExecutionHistoryEntry[] {
    if (!projectId) return [...this.history];
    return this.history.filter((entry) => entry.projectId === projectId);
  }

  public clearHistory(): void {
    this.history.length = 0;
  }

  public async run<TOutput = unknown>(
    policy: SandboxPolicy,
    actor: SecurityPrincipal,
    task: SandboxTask<TOutput>,
  ): Promise<SandboxExecutionReport<TOutput>> {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'runtime',
      action: 'execute',
      projectId: policy.projectId,
      resourceId: 'sandbox',
    });

    if (!Number.isFinite(policy.maxOutputBytes) || policy.maxOutputBytes < 0) {
      throw new ValidationError('Sandbox maxOutputBytes must be a non-negative finite number.', {
        code: 'INVALID_SANDBOX_POLICY',
      });
    }

    const scopedPrincipal = this.createScopedPrincipal(policy, policy.projectId);
    const context: SandboxTaskContext = Object.freeze({
      scopedPrincipal,
      env: Object.freeze({ ...(policy.env ?? {}) }),
      token: policy.token,
    });

    const measured = await measureExecution(async () => {
      try {
        policy.token?.throwIfCancelled();
        const execution = this.provider
          ? this.provider.execute(policy, context, task)
          : Promise.resolve(task(scopedPrincipal, context));

        const output = await withTimeout(
          execution,
          policy.timeoutMs,
          `Sandbox(${policy.projectId})`,
        );
        policy.token?.throwIfCancelled();

        const outputBytes = textEncoder.encode(JSON.stringify(output) ?? '').byteLength;
        if (outputBytes > policy.maxOutputBytes) {
          throw new OperationalError(
            `Sandbox output (${outputBytes} bytes) exceeded maxOutputBytes (${policy.maxOutputBytes}).`,
            { code: 'SANDBOX_OUTPUT_LIMIT_EXCEEDED' },
          );
        }
        return { ok: true as const, output, outputBytes };
      } catch (error) {
        return {
          ok: false as const,
          error: normalizeError(error, 'SANDBOX_EXECUTION_FAILED'),
          outputBytes: 0,
        };
      }
    });

    const executedAt = createTimestamp();
    this.recordHistory({
      id: createId('sbx'),
      projectId: policy.projectId,
      actorId: actor.id,
      ok: measured.result.ok,
      durationMs: measured.durationMs,
      outputBytes: measured.result.outputBytes,
      executedAt,
      ...(!measured.result.ok ? { errorCode: measured.result.error.code } : {}),
    });

    if (measured.result.ok) {
      return {
        ok: true,
        projectId: policy.projectId,
        durationMs: measured.durationMs,
        contract: this.contract,
        executedAt,
        outputBytes: measured.result.outputBytes,
        output: measured.result.output,
      };
    }

    return {
      ok: false,
      projectId: policy.projectId,
      durationMs: measured.durationMs,
      contract: this.contract,
      executedAt,
      outputBytes: 0,
      error: measured.result.error.toJSON(),
    };
  }

  private recordHistory(entry: SandboxExecutionHistoryEntry): void {
    this.history.push(entry);
    if (this.history.length > this.maxHistoryEntries) {
      this.history.splice(0, this.history.length - this.maxHistoryEntries);
    }
  }
}
