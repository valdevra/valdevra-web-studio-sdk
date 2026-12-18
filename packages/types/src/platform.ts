/**
 * Logging, configuration, permissions, and extensibility shared contracts.
 */

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface LogRecord {
  readonly level: LogLevel;
  readonly message: string;
  readonly timestamp: string;
  readonly namespace?: string;
  readonly correlationId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly error?: unknown;
}

export interface LogTransport {
  readonly name: string;
  write(record: LogRecord): void;
}

export interface Logger {
  readonly level: LogLevel;
  readonly namespace?: string | undefined;
  trace(message: string, metadata?: Readonly<Record<string, unknown>>): void;
  debug(message: string, metadata?: Readonly<Record<string, unknown>>): void;
  info(message: string, metadata?: Readonly<Record<string, unknown>>): void;
  warn(message: string, metadata?: Readonly<Record<string, unknown>>): void;
  error(message: string, error?: unknown, metadata?: Readonly<Record<string, unknown>>): void;
  fatal(message: string, error?: unknown, metadata?: Readonly<Record<string, unknown>>): void;
  child(namespace: string, context?: Readonly<Record<string, unknown>>): Logger;
}

export type ConfigCategory =
  | 'sdk'
  | 'platform'
  | 'project'
  | 'module'
  | 'plugin'
  | 'extension'
  | 'framework'
  | 'language'
  | 'environment'
  | 'runtime'
  | 'agent'
  | 'workflow'
  | 'generator';

export type ConfigEnvironment =
  | 'development'
  | 'testing'
  | 'preview'
  | 'staging'
  | 'production';

export interface SecretReference {
  readonly $secret: string;
  readonly provider?: string;
  readonly version?: string;
}

export interface ConfigValidationIssue {
  readonly path: string;
  readonly message: string;
  readonly code: string;
}

export interface ConfigSnapshot<TConfig extends Record<string, unknown> = Record<string, unknown>> {
  readonly id: string;
  readonly category: ConfigCategory;
  readonly environment: ConfigEnvironment;
  readonly schemaVersion: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly data: Readonly<TConfig>;
}

export type PermissionScope =
  | 'platform'
  | 'project'
  | 'resource'
  | 'file'
  | 'module'
  | 'plugin'
  | 'extension'
  | 'tool'
  | 'database'
  | 'runtime'
  | 'deployment'
  | 'secret'
  | 'agent'
  | 'memory'
  | 'artifact'
  | 'workflow'
  | 'generator';

export interface EventEnvelope<TPayload = unknown> {
  readonly id: string;
  readonly type: string;
  readonly timestamp: string;
  readonly source: string;
  readonly payload: TPayload;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ExtensionManifestBase {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly permissions?: readonly string[];
}
