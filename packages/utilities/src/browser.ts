/**
 * Graceful browser capability detection and Web Worker task delegation contracts.
 * Never assumes browser globals exist; safe in SSR, workers, and Node.js test hosts.
 */

export interface BrowserCapabilityReport {
  readonly isBrowser: boolean;
  readonly fetch: boolean;
  readonly abortController: boolean;
  readonly webWorker: boolean;
  readonly cryptoSubtle: boolean;
  readonly indexedDb: boolean;
  readonly localStorage: boolean;
  readonly readableStream: boolean;
  readonly performanceNow: boolean;
  readonly fileSystemAccess: boolean;
}

function hasStorageAccess(scope: Record<string, unknown>, key: string): boolean {
  try {
    const candidate = scope[key];
    return typeof candidate === 'object' && candidate !== null;
  } catch {
    return false;
  }
}

export function detectBrowserCapabilities(
  targetScope: unknown = globalThis,
): BrowserCapabilityReport {
  const scope =
    typeof targetScope === 'object' && targetScope !== null
      ? (targetScope as Record<string, unknown>)
      : {};

  const isBrowser =
    typeof scope['window'] === 'object' &&
    scope['window'] !== null &&
    typeof scope['document'] === 'object' &&
    scope['document'] !== null;

  const cryptoObj =
    typeof scope['crypto'] === 'object' && scope['crypto'] !== null
      ? (scope['crypto'] as Record<string, unknown>)
      : undefined;

  const perfObj =
    typeof scope['performance'] === 'object' && scope['performance'] !== null
      ? (scope['performance'] as Record<string, unknown>)
      : undefined;

  return {
    isBrowser,
    fetch: typeof scope['fetch'] === 'function',
    abortController: typeof scope['AbortController'] === 'function',
    webWorker: typeof scope['Worker'] === 'function',
    cryptoSubtle: typeof cryptoObj?.['subtle'] === 'object' && cryptoObj['subtle'] !== null,
    indexedDb: hasStorageAccess(scope, 'indexedDB'),
    localStorage: hasStorageAccess(scope, 'localStorage'),
    readableStream: typeof scope['ReadableStream'] === 'function',
    performanceNow: typeof perfObj?.['now'] === 'function',
    fileSystemAccess: typeof scope['showDirectoryPicker'] === 'function',
  };
}

export interface WorkerTaskRequest<TInput = unknown> {
  readonly type: string;
  readonly payload: TInput;
}

export interface WorkerTaskResult<TOutput = unknown> {
  readonly value: TOutput;
  readonly executedIn: 'worker' | 'main-thread-fallback';
}

export interface WorkerTaskRunner {
  readonly isWorkerBacked: boolean;
  run<TInput, TOutput>(request: WorkerTaskRequest<TInput>): Promise<WorkerTaskResult<TOutput>>;
  dispose(): Promise<void> | void;
}

export type WorkerTaskHandler<TInput = unknown, TOutput = unknown> = (
  payload: TInput,
) => Promise<TOutput> | TOutput;

/**
 * Honest async fallback runner that executes registered tasks asynchronously on
 * the current thread via microtask scheduling when no dedicated Web Worker host
 * is configured or available.
 */
export class FallbackWorkerTaskRunner implements WorkerTaskRunner {
  public readonly isWorkerBacked = false;
  private readonly handlers = new Map<string, WorkerTaskHandler>();
  private disposed = false;

  public register<TInput, TOutput>(
    type: string,
    handler: WorkerTaskHandler<TInput, TOutput>,
  ): void {
    this.handlers.set(type, handler as WorkerTaskHandler);
  }

  public async run<TInput, TOutput>(
    request: WorkerTaskRequest<TInput>,
  ): Promise<WorkerTaskResult<TOutput>> {
    if (this.disposed) {
      throw new Error('FallbackWorkerTaskRunner has been disposed.');
    }
    const handler = this.handlers.get(request.type);
    if (!handler) {
      throw new Error(`No worker task handler registered for type "${request.type}".`);
    }
    await Promise.resolve();
    const value = (await handler(request.payload)) as TOutput;
    return {
      value,
      executedIn: 'main-thread-fallback',
    };
  }

  public dispose(): void {
    this.disposed = true;
    this.handlers.clear();
  }
}
