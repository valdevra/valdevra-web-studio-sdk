/**
 * Explicit Result<T, E>, error classification, and error serialization contracts.
 */

export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

export interface Err<E> {
  readonly ok: false;
  readonly error: E;
}

export type Result<T, E = SerializedError> = Ok<T> | Err<E>;

export type ErrorCategory =
  | 'validation'
  | 'operational'
  | 'integration'
  | 'lifecycle'
  | 'dependency'
  | 'configuration'
  | 'security'
  | 'unknown';

export type ErrorSeverity = 'low' | 'medium' | 'high' | 'critical';

export interface SerializedError {
  readonly name: string;
  readonly code: string;
  readonly message: string;
  readonly category: ErrorCategory;
  readonly severity: ErrorSeverity;
  readonly retryable: boolean;
  readonly timestamp: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly cause?: SerializedError | string;
}
