import {
  createId,
  createTimestamp,
  measureExecution,
  withTimeout,
  type CancellationToken,
} from '@valdevra/utilities';
import { OperationalError, normalizeError } from '@valdevra/core';
import type { AuthorizationEngine, SecurityPrincipal } from '@valdevra/security';
import type { ExecutionLocality } from './providers.ts';

export type RuntimeTarget = 'node' | 'browser' | 'edge' | 'worker';

export interface RuntimeHandlerContext {
  readonly projectId: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly principal: SecurityPrincipal;
  readonly token?: CancellationToken;
}

export type RuntimeCommandHandler = (
  ctx: RuntimeHandlerContext,
) => Promise<unknown> | unknown;

export interface ExecutionRequest {
  readonly projectId: string;
  readonly target: RuntimeTarget;
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly principal: SecurityPrincipal;
  readonly token?: CancellationToken;
}

export interface ExecutionResult {
  readonly ok: boolean;
  readonly target: RuntimeTarget;
  readonly command: string;
  readonly durationMs: number;
  readonly finishedAt: string;
  readonly output?: unknown;
  readonly error?: ReturnType<OperationalError['toJSON']>;
}

export type RuntimeProcessStatus = 'starting' | 'running' | 'stopped' | 'failed';

export interface RuntimeProcessHealth {
  readonly processId: string;
  readonly status: RuntimeProcessStatus;
  readonly healthy: boolean;
  readonly checkedAt: string;
  readonly detail?: string;
}

export interface RuntimeProcessRecord {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly target: RuntimeTarget;
  readonly command: string;
  readonly status: RuntimeProcessStatus;
  readonly startedAt: string;
  readonly stoppedAt?: string;
  readonly port?: number;
  readonly url?: string;
  readonly providerId?: string;
  readonly error?: ReturnType<OperationalError['toJSON']>;
}

export interface RuntimeProcessStartRequest {
  readonly id?: string;
  readonly projectId: string;
  readonly name: string;
  readonly target: RuntimeTarget;
  readonly command: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly port?: number;
  readonly principal: SecurityPrincipal;
  readonly token?: CancellationToken;
}

export interface RuntimeProviderHandle {
  readonly url?: string;
  stop?: () => Promise<void> | void;
  checkHealth?: () =>
    | Promise<{ readonly healthy: boolean; readonly detail?: string }>
    | { readonly healthy: boolean; readonly detail?: string };
}

export interface RuntimeProvider {
  readonly id: string;
  readonly locality?: ExecutionLocality;
  readonly supportedTargets: readonly RuntimeTarget[];
  startProcess(
    request: RuntimeProcessStartRequest & {
      readonly id: string;
      readonly log: (line: string) => void;
    },
  ): Promise<RuntimeProviderHandle> | RuntimeProviderHandle;
}

interface ManagedProcessEntry {
  record: RuntimeProcessRecord;
  handle: RuntimeProviderHandle | undefined;
  readonly logs: string[];
}

const DEFAULT_MAX_LOG_LINES = 200;
const DEFAULT_MAX_PROCESSES = 500;

function extractProviderHandle(value: unknown): RuntimeProviderHandle | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as Record<string, unknown>;
  const stop = typeof candidate['stop'] === 'function' ? (candidate['stop'] as RuntimeProviderHandle['stop']) : undefined;
  const checkHealth =
    typeof candidate['checkHealth'] === 'function'
      ? (candidate['checkHealth'] as RuntimeProviderHandle['checkHealth'])
      : undefined;
  const url = typeof candidate['url'] === 'string' ? candidate['url'] : undefined;
  if (!stop && !checkHealth && url === undefined) return undefined;
  return {
    ...(url !== undefined ? { url } : {}),
    ...(stop ? { stop } : {}),
    ...(checkHealth ? { checkHealth } : {}),
  };
}

export class RuntimeManager {
  private readonly handlers = new Map<string, RuntimeCommandHandler>();
  private readonly providers = new Map<string, RuntimeProvider>();
  private readonly processes = new Map<string, ManagedProcessEntry>();
  private readonly authorization: AuthorizationEngine;
  private readonly maxLogLines: number;
  private readonly maxProcesses: number;

  constructor(
    authorization: AuthorizationEngine,
    options: { readonly maxLogLines?: number; readonly maxProcesses?: number } = {},
  ) {
    this.authorization = authorization;
    this.maxLogLines = Math.max(1, options.maxLogLines ?? DEFAULT_MAX_LOG_LINES);
    this.maxProcesses = Math.max(1, options.maxProcesses ?? DEFAULT_MAX_PROCESSES);
  }

  public registerCommand(command: string, handler: RuntimeCommandHandler): void {
    this.handlers.set(command, handler);
  }

  public listCommands(): readonly string[] {
    return [...this.handlers.keys()];
  }

  public registerProvider(provider: RuntimeProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): readonly RuntimeProvider[] {
    return [...this.providers.values()];
  }

  public async execute(request: ExecutionRequest): Promise<ExecutionResult> {
    this.authorization.authorizeOrThrow({
      principal: request.principal,
      scope: 'runtime',
      action: 'execute',
      projectId: request.projectId,
      resourceId: request.command,
    });

    const handler = this.handlers.get(request.command);
    if (!handler) {
      throw new OperationalError(
        `Runtime command "${request.command}" is not registered (raw shell/eval execution is disabled).`,
        { code: 'RUNTIME_COMMAND_NOT_REGISTERED', metadata: { command: request.command } },
      );
    }

    const timeoutMs = request.timeoutMs ?? 5000;
    const measured = await measureExecution(async () => {
      try {
        request.token?.throwIfCancelled();
        const output = await withTimeout(
          Promise.resolve(
            handler({
              projectId: request.projectId,
              command: request.command,
              args: request.args ?? [],
              env: request.env ?? {},
              principal: request.principal,
              ...(request.token ? { token: request.token } : {}),
            }),
          ),
          timeoutMs,
          `Runtime command "${request.command}"`,
        );
        return { ok: true as const, output };
      } catch (error) {
        return { ok: false as const, error: normalizeError(error, 'RUNTIME_EXECUTION_FAILED') };
      }
    });

    if (measured.result.ok) {
      return {
        ok: true,
        target: request.target,
        command: request.command,
        durationMs: measured.durationMs,
        finishedAt: createTimestamp(),
        output: measured.result.output,
      };
    }

    return {
      ok: false,
      target: request.target,
      command: request.command,
      durationMs: measured.durationMs,
      finishedAt: createTimestamp(),
      error: measured.result.error.toJSON(),
    };
  }

  public async startProcess(request: RuntimeProcessStartRequest): Promise<RuntimeProcessRecord> {
    this.authorization.authorizeOrThrow({
      principal: request.principal,
      scope: 'runtime',
      action: 'execute',
      projectId: request.projectId,
      resourceId: request.command,
    });

    const id = request.id ?? createId('proc');
    const existing = this.processes.get(id);
    if (existing && (existing.record.status === 'running' || existing.record.status === 'starting')) {
      throw new OperationalError(`Runtime process "${id}" is already ${existing.record.status}.`, {
        code: 'RUNTIME_PROCESS_ALREADY_RUNNING',
        metadata: { processId: id },
      });
    }

    const provider = [...this.providers.values()].find((p) =>
      p.supportedTargets.includes(request.target),
    );
    const handler = this.handlers.get(request.command);
    if (!provider && !handler) {
      throw new OperationalError(
        `No runtime provider or registered command "${request.command}" can start target "${request.target}" (raw shell/eval execution is disabled).`,
        {
          code: 'RUNTIME_COMMAND_NOT_REGISTERED',
          metadata: { command: request.command, target: request.target },
        },
      );
    }

    const startedAt = createTimestamp();
    const entry: ManagedProcessEntry = {
      record: {
        id,
        projectId: request.projectId,
        name: request.name,
        target: request.target,
        command: request.command,
        status: 'starting',
        startedAt,
        ...(request.port !== undefined ? { port: request.port } : {}),
        ...(provider ? { providerId: provider.id } : {}),
      },
      handle: undefined,
      logs: [],
    };
    this.processes.delete(id);
    this.processes.set(id, entry);
    this.pruneFinishedProcesses();

    const log = (line: string): void => {
      this.appendLog(entry, line);
    };

    try {
      request.token?.throwIfCancelled();
      log(`Starting process "${request.name}" (${request.command}) on target "${request.target}".`);

      let handle: RuntimeProviderHandle | undefined;
      if (provider) {
        handle = await provider.startProcess({ ...request, id, log });
      } else if (handler) {
        const result = await handler({
          projectId: request.projectId,
          command: request.command,
          args: request.args ?? [],
          env: request.env ?? {},
          principal: request.principal,
          ...(request.token ? { token: request.token } : {}),
        });
        handle = extractProviderHandle(result);
        if (typeof result === 'string' && result.trim()) {
          log(result);
        }
      }

      const derivedUrl =
        handle?.url ?? (request.port !== undefined ? `http://localhost:${request.port}` : undefined);
      entry.handle = handle;
      entry.record = {
        ...entry.record,
        status: 'running',
        ...(derivedUrl !== undefined ? { url: derivedUrl } : {}),
      };
      log(`Process "${request.name}" is running${derivedUrl ? ` at ${derivedUrl}` : ''}.`);
      return entry.record;
    } catch (error) {
      const normalized = normalizeError(error, 'RUNTIME_PROCESS_START_FAILED');
      entry.record = {
        ...entry.record,
        status: 'failed',
        stoppedAt: createTimestamp(),
        error: normalized.toJSON(),
      };
      log(`Process "${request.name}" failed: ${normalized.message}`);
      this.pruneFinishedProcesses();
      return entry.record;
    }
  }

  public async stopProcess(
    processId: string,
    actor: SecurityPrincipal,
  ): Promise<RuntimeProcessRecord> {
    const entry = this.processes.get(processId);
    if (!entry) {
      throw new OperationalError(`Runtime process "${processId}" was not found.`, {
        code: 'RUNTIME_PROCESS_NOT_FOUND',
        metadata: { processId },
      });
    }

    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'runtime',
      action: 'execute',
      projectId: entry.record.projectId,
      resourceId: entry.record.command,
    });

    if (entry.record.status === 'stopped') {
      return entry.record;
    }

    try {
      await entry.handle?.stop?.();
      entry.record = {
        ...entry.record,
        status: 'stopped',
        stoppedAt: createTimestamp(),
      };
      this.appendLog(entry, `Process "${entry.record.name}" stopped.`);
    } catch (error) {
      const normalized = normalizeError(error, 'RUNTIME_PROCESS_STOP_FAILED');
      entry.record = {
        ...entry.record,
        status: 'failed',
        stoppedAt: createTimestamp(),
        error: normalized.toJSON(),
      };
      this.appendLog(entry, `Process stop error: ${normalized.message}`);
    }

    this.pruneFinishedProcesses();
    return entry.record;
  }

  public getProcess(processId: string): RuntimeProcessRecord | undefined {
    return this.processes.get(processId)?.record;
  }

  public listProcesses(projectId?: string): readonly RuntimeProcessRecord[] {
    return [...this.processes.values()]
      .map((entry) => entry.record)
      .filter((record) => !projectId || record.projectId === projectId);
  }

  public getProcessLogs(processId: string, limit?: number): readonly string[] {
    const entry = this.processes.get(processId);
    if (!entry) return [];
    if (limit !== undefined && limit >= 0) {
      if (limit === 0) return [];
      return entry.logs.slice(-limit);
    }
    return [...entry.logs];
  }

  public async checkProcessHealth(processId: string): Promise<RuntimeProcessHealth> {
    const entry = this.processes.get(processId);
    const checkedAt = createTimestamp();
    if (!entry) {
      throw new OperationalError(`Runtime process "${processId}" was not found.`, {
        code: 'RUNTIME_PROCESS_NOT_FOUND',
        metadata: { processId },
      });
    }

    if (entry.record.status !== 'running') {
      return {
        processId,
        status: entry.record.status,
        healthy: false,
        checkedAt,
        detail: `Process is currently ${entry.record.status}.`,
      };
    }

    if (entry.handle?.checkHealth) {
      try {
        const probe = await entry.handle.checkHealth();
        return {
          processId,
          status: entry.record.status,
          healthy: probe.healthy,
          checkedAt,
          ...(probe.detail !== undefined ? { detail: probe.detail } : {}),
        };
      } catch (error) {
        const normalized = normalizeError(error, 'RUNTIME_HEALTH_CHECK_FAILED');
        return {
          processId,
          status: entry.record.status,
          healthy: false,
          checkedAt,
          detail: normalized.message,
        };
      }
    }

    return {
      processId,
      status: entry.record.status,
      healthy: true,
      checkedAt,
      detail: 'Managed in-process runtime handle is active.',
    };
  }

  public async shutdownAll(actor: SecurityPrincipal): Promise<readonly RuntimeProcessRecord[]> {
    const stopped: RuntimeProcessRecord[] = [];
    for (const entry of this.processes.values()) {
      if (entry.record.status === 'running' || entry.record.status === 'starting') {
        stopped.push(await this.stopProcess(entry.record.id, actor));
      }
    }
    return stopped;
  }

  private appendLog(entry: ManagedProcessEntry, line: string): void {
    entry.logs.push(`[${createTimestamp()}] ${line}`);
    if (entry.logs.length > this.maxLogLines) {
      entry.logs.splice(0, entry.logs.length - this.maxLogLines);
    }
  }

  private pruneFinishedProcesses(): void {
    if (this.processes.size <= this.maxProcesses) {
      return;
    }
    for (const [id, entry] of this.processes) {
      if (this.processes.size <= this.maxProcesses) {
        break;
      }
      if (entry.record.status === 'stopped' || entry.record.status === 'failed') {
        this.processes.delete(id);
      }
    }
  }
}
