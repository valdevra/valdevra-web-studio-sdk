export interface CancellationToken {
  readonly isCancelled: boolean;
  readonly reason: string | undefined;
  cancel(reason?: string): void;
  throwIfCancelled(): void;
  onCancel(listener: (reason?: string) => void): () => void;
}

export function createCancellationToken(): CancellationToken {
  let cancelled = false;
  let cancelReason: string | undefined;
  const listeners = new Set<(reason?: string) => void>();

  return {
    get isCancelled(): boolean {
      return cancelled;
    },
    get reason(): string | undefined {
      return cancelReason;
    },
    cancel(reason?: string): void {
      if (cancelled) return;
      cancelled = true;
      cancelReason = reason ?? 'Operation cancelled';
      for (const listener of listeners) {
        try {
          listener(cancelReason);
        } catch {
          // Listener cleanup errors are isolated from cancellation propagation.
        }
      }
      listeners.clear();
    },
    throwIfCancelled(): void {
      if (cancelled) {
        throw new Error(cancelReason ?? 'Operation cancelled');
      }
    },
    onCancel(listener: (reason?: string) => void): () => void {
      if (cancelled) {
        try {
          listener(cancelReason);
        } catch {
          // Listener cleanup errors are isolated from cancellation propagation.
        }
        return () => undefined;
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label = 'Operation',
): Promise<T> {
  if (timeoutMs <= 0 || !Number.isFinite(timeoutMs)) {
    throw new Error(`Timeout must be a positive finite number, received ${timeoutMs}.`);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface RetryOptions {
  readonly maxAttempts: number;
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly backoffFactor?: number;
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
  readonly token?: CancellationToken;
}

function sleepWithCancellation(delayMs: number, token?: CancellationToken): Promise<void> {
  if (!token) {
    return new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, delayMs)));
  }
  token.throwIfCancelled();
  return new Promise<void>((resolve, reject) => {
    const onCancelUnsub = token.onCancel((reason) => {
      clearTimeout(timer);
      reject(new Error(reason ?? 'Operation cancelled'));
    });
    const timer = setTimeout(() => {
      onCancelUnsub();
      resolve();
    }, Math.max(0, delayMs));
  });
}

export async function retryWithBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts));
  const initialDelayMs = options.initialDelayMs ?? 50;
  const maxDelayMs = options.maxDelayMs ?? 2000;
  const backoffFactor = options.backoffFactor ?? 2;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    options.token?.throwIfCancelled();
    try {
      return await operation(attempt);
    } catch (error) {
      options.token?.throwIfCancelled();
      lastError = error;
      if (attempt >= maxAttempts) break;
      if (options.shouldRetry && !options.shouldRetry(error, attempt)) break;
      const delay = Math.min(maxDelayMs, initialDelayMs * Math.pow(backoffFactor, attempt - 1));
      await sleepWithCancellation(delay, options.token);
    }
  }

  throw lastError;
}

export async function runWithConcurrency<TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  worker: (item: TInput, index: number) => Promise<TOutput>,
): Promise<TOutput[]> {
  if (concurrency < 1 || !Number.isFinite(concurrency)) {
    throw new Error(`Concurrency must be >= 1, received ${concurrency}.`);
  }
  const results = new Array<TOutput>(items.length);
  let cursor = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      const item = items[index]!;
      results[index] = await worker(item, index);
    }
  }

  const workerCount = Math.min(Math.floor(concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export async function measureExecution<T>(
  operation: () => Promise<T> | T,
): Promise<{ readonly result: T; readonly durationMs: number }> {
  const start = performance.now();
  const result = await operation();
  const durationMs = Number((performance.now() - start).toFixed(3));
  return { result, durationMs };
}

export interface RequestDeduplicator<T = unknown> {
  run<TResult extends T = T>(key: string, factory: () => Promise<TResult>): Promise<TResult>;
  has(key: string): boolean;
  size(): number;
  clear(): void;
}

/**
 * Coalesces concurrent in-flight async operations sharing the same key.
 * Entries are removed as soon as the promise settles so subsequent calls execute fresh.
 */
export function createRequestDeduplicator<T = unknown>(): RequestDeduplicator<T> {
  const inflight = new Map<string, Promise<T>>();

  return {
    run<TResult extends T = T>(key: string, factory: () => Promise<TResult>): Promise<TResult> {
      const existing = inflight.get(key);
      if (existing) {
        return existing as Promise<TResult>;
      }
      const promise = Promise.resolve()
        .then(() => factory())
        .finally(() => {
          if (inflight.get(key) === promise) {
            inflight.delete(key);
          }
        });
      inflight.set(key, promise);
      return promise;
    },
    has(key: string): boolean {
      return inflight.has(key);
    },
    size(): number {
      return inflight.size;
    },
    clear(): void {
      inflight.clear();
    },
  };
}
