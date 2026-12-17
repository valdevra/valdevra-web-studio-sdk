import type { LogLevel, LogRecord, LogTransport, Logger } from '@valdevra/types';
import {
  DEFAULT_SENSITIVE_KEY_PATTERN,
  createTimestamp,
  isForbiddenKey,
  isPlainObject,
} from '@valdevra/utilities';
import { isValdevraError } from './errors.ts';

export const LOG_LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

export function redactSensitiveData(
  value: unknown,
  mask = '[REDACTED]',
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactSensitiveData(item, mask, seen));
    }

    if (isPlainObject(value)) {
      const obj = value as Record<string, unknown>;
      if (typeof obj['$secret'] === 'string') {
        return { $secret: obj['$secret'], resolved: mask };
      }
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        if (isForbiddenKey(key)) continue;
        if (DEFAULT_SENSITIVE_KEY_PATTERN.test(key)) {
          out[key] = mask;
        } else {
          out[key] = redactSensitiveData(entry, mask, seen);
        }
      }
      return out;
    }

    return value;
  } finally {
    seen.delete(value);
  }
}

export class MemoryLogTransport implements LogTransport {
  public readonly name = 'memory';
  private readonly records: LogRecord[] = [];
  private readonly maxRecords: number;

  constructor(maxRecords = 250) {
    this.maxRecords = Math.max(1, maxRecords);
  }

  public write(record: LogRecord): void {
    this.records.push(record);
    if (this.records.length > this.maxRecords) {
      this.records.shift();
    }
  }

  public getRecords(): readonly LogRecord[] {
    return [...this.records];
  }

  public clear(): void {
    this.records.length = 0;
  }
}

export class ConsoleLogTransport implements LogTransport {
  public readonly name = 'console';

  public write(record: LogRecord): void {
    const prefix = record.namespace ? `[${record.namespace}]` : '[valdevra]';
    const line = `${record.timestamp} ${record.level.toUpperCase()} ${prefix} ${record.message}`;
    if (record.level === 'error' || record.level === 'fatal') {
      console.error(line, record.metadata ?? '', record.error ?? '');
    } else if (record.level === 'warn') {
      console.warn(line, record.metadata ?? '');
    } else {
      console.info(line, record.metadata ?? '');
    }
  }
}

export interface StructuredLoggerOptions {
  readonly level?: LogLevel;
  readonly namespace?: string;
  readonly correlationId?: string;
  readonly context?: Readonly<Record<string, unknown>>;
  readonly transports?: readonly LogTransport[];
  readonly redact?: boolean;
}

export class StructuredLogger implements Logger {
  public readonly level: LogLevel;
  public readonly namespace: string | undefined;
  private readonly correlationId: string | undefined;
  private readonly context: Readonly<Record<string, unknown>> | undefined;
  private readonly transports: readonly LogTransport[];
  private readonly redact: boolean;

  constructor(options: StructuredLoggerOptions = {}) {
    this.level = options.level ?? 'info';
    this.namespace = options.namespace;
    this.correlationId = options.correlationId;
    this.context = options.context;
    this.transports = options.transports ?? [];
    this.redact = options.redact ?? true;
  }

  public trace(message: string, metadata?: Readonly<Record<string, unknown>>): void {
    this.emit('trace', message, undefined, metadata);
  }

  public debug(message: string, metadata?: Readonly<Record<string, unknown>>): void {
    this.emit('debug', message, undefined, metadata);
  }

  public info(message: string, metadata?: Readonly<Record<string, unknown>>): void {
    this.emit('info', message, undefined, metadata);
  }

  public warn(message: string, metadata?: Readonly<Record<string, unknown>>): void {
    this.emit('warn', message, undefined, metadata);
  }

  public error(
    message: string,
    error?: unknown,
    metadata?: Readonly<Record<string, unknown>>,
  ): void {
    this.emit('error', message, error, metadata);
  }

  public fatal(
    message: string,
    error?: unknown,
    metadata?: Readonly<Record<string, unknown>>,
  ): void {
    this.emit('fatal', message, error, metadata);
  }

  public child(namespace: string, context?: Readonly<Record<string, unknown>>): Logger {
    const mergedNs = this.namespace ? `${this.namespace}:${namespace}` : namespace;
    const mergedContext =
      this.context || context ? { ...(this.context ?? {}), ...(context ?? {}) } : undefined;
    return new StructuredLogger({
      level: this.level,
      namespace: mergedNs,
      ...(this.correlationId !== undefined ? { correlationId: this.correlationId } : {}),
      ...(mergedContext !== undefined ? { context: mergedContext } : {}),
      transports: this.transports,
      redact: this.redact,
    });
  }

  private emit(
    level: LogLevel,
    message: string,
    error?: unknown,
    metadata?: Readonly<Record<string, unknown>>,
  ): void {
    if ((LOG_LEVEL_PRIORITY[level] ?? 0) < (LOG_LEVEL_PRIORITY[this.level] ?? 0)) {
      return;
    }

    const combinedMeta =
      this.context || metadata ? { ...(this.context ?? {}), ...(metadata ?? {}) } : undefined;
    const safeMeta =
      combinedMeta !== undefined
        ? ((this.redact ? redactSensitiveData(combinedMeta) : combinedMeta) as Record<string, unknown>)
        : undefined;

    const rawError =
      error === undefined
        ? undefined
        : isValdevraError(error)
          ? error.toJSON()
          : error instanceof Error
            ? { name: error.name, message: error.message }
            : error;
    const formattedError =
      rawError !== undefined && this.redact ? redactSensitiveData(rawError) : rawError;

    const record: LogRecord = {
      level,
      message,
      timestamp: createTimestamp(),
      ...(this.namespace !== undefined ? { namespace: this.namespace } : {}),
      ...(this.correlationId !== undefined ? { correlationId: this.correlationId } : {}),
      ...(safeMeta !== undefined ? { metadata: safeMeta } : {}),
      ...(formattedError !== undefined ? { error: formattedError } : {}),
    };

    for (const transport of this.transports) {
      try {
        transport.write(record);
      } catch {
        // Transport failure must not break SDK execution.
      }
    }
  }
}

export function createLogger(options?: StructuredLoggerOptions): Logger {
  return new StructuredLogger(options);
}
