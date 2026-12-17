import type {
  ErrorCategory,
  ErrorSeverity,
  SerializedError,
} from '@valdevra/types';
import { createTimestamp } from '@valdevra/utilities';

export interface ValdevraErrorOptions {
  readonly code: string;
  readonly category?: ErrorCategory;
  readonly severity?: ErrorSeverity;
  readonly retryable?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

export class ValdevraError extends Error {
  public readonly code: string;
  public readonly category: ErrorCategory;
  public readonly severity: ErrorSeverity;
  public readonly retryable: boolean;
  public readonly timestamp: string;
  public readonly metadata?: Readonly<Record<string, unknown>>;

  constructor(message: string, options: ValdevraErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code;
    this.category = options.category ?? 'operational';
    this.severity = options.severity ?? 'medium';
    this.retryable = options.retryable ?? false;
    this.timestamp = createTimestamp();
    if (options.metadata !== undefined) {
      this.metadata = options.metadata;
    }
  }

  public toJSON(): SerializedError {
    const serializedCause =
      this.cause instanceof ValdevraError
        ? this.cause.toJSON()
        : this.cause instanceof Error
          ? this.cause.message
          : this.cause !== undefined
            ? String(this.cause)
            : undefined;

    return {
      name: this.name,
      code: this.code,
      message: this.message,
      category: this.category,
      severity: this.severity,
      retryable: this.retryable,
      timestamp: this.timestamp,
      ...(this.metadata !== undefined ? { metadata: this.metadata } : {}),
      ...(serializedCause !== undefined ? { cause: serializedCause } : {}),
    };
  }
}

export class ValidationError extends ValdevraError {
  constructor(message: string, options: Omit<ValdevraErrorOptions, 'category'> = { code: 'VALIDATION_ERROR' }) {
    super(message, { ...options, category: 'validation', severity: options.severity ?? 'low', retryable: false });
  }
}

export class OperationalError extends ValdevraError {
  constructor(message: string, options: Omit<ValdevraErrorOptions, 'category'> = { code: 'OPERATIONAL_ERROR' }) {
    super(message, { ...options, category: 'operational' });
  }
}

export class IntegrationError extends ValdevraError {
  constructor(message: string, options: Omit<ValdevraErrorOptions, 'category'> = { code: 'INTEGRATION_ERROR' }) {
    super(message, { ...options, category: 'integration', retryable: options.retryable ?? true });
  }
}

export class LifecycleError extends ValdevraError {
  constructor(message: string, options: Omit<ValdevraErrorOptions, 'category'> = { code: 'LIFECYCLE_ERROR' }) {
    super(message, { ...options, category: 'lifecycle', severity: options.severity ?? 'high' });
  }
}

export class DependencyError extends ValdevraError {
  constructor(message: string, options: Omit<ValdevraErrorOptions, 'category'> = { code: 'DEPENDENCY_ERROR' }) {
    super(message, { ...options, category: 'dependency', severity: options.severity ?? 'high' });
  }
}

export class ConfigurationError extends ValdevraError {
  constructor(message: string, options: Omit<ValdevraErrorOptions, 'category'> = { code: 'CONFIGURATION_ERROR' }) {
    super(message, { ...options, category: 'configuration', severity: options.severity ?? 'medium' });
  }
}

export function isValdevraError(value: unknown): value is ValdevraError {
  return value instanceof ValdevraError;
}

export function normalizeError(error: unknown, fallbackCode = 'UNKNOWN_ERROR'): ValdevraError {
  if (error instanceof ValdevraError) {
    return error;
  }
  if (error instanceof Error) {
    return new OperationalError(error.message || 'An unexpected error occurred', {
      code: fallbackCode,
      cause: error,
    });
  }
  return new OperationalError(typeof error === 'string' ? error : 'Unknown non-error value thrown', {
    code: fallbackCode,
    metadata: { rawType: typeof error },
  });
}
