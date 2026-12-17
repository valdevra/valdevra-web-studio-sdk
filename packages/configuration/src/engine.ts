import type {
  ConfigCategory,
  ConfigEnvironment,
  ConfigSnapshot,
  ConfigValidationIssue,
} from '@valdevra/types';
import {
  createId,
  createTimestamp,
  deepFreeze,
  deepMerge,
  isForbiddenKey,
  isPlainObject,
  safeJsonStringify,
} from '@valdevra/utilities';
import { ConfigurationError } from '@valdevra/core';
import {
  migrateConfigData,
  validateConfig,
  type ConfigFieldSchema,
  type ConfigSchemaDefinition,
} from './schema.ts';
import {
  isSecretRef,
  redactConfigSecrets,
  resolveSecretRefs,
  type SecretProvider,
} from './secrets.ts';

export interface ConfigurationEngineOptions<TConfig extends Record<string, unknown>> {
  readonly category: ConfigCategory;
  readonly environment?: ConfigEnvironment;
  readonly schema: ConfigSchemaDefinition<TConfig>;
  readonly initialValues?: Partial<TConfig>;
  readonly initialSchemaVersion?: string;
  readonly environmentOverrides?: Partial<Record<ConfigEnvironment, Partial<TConfig>>>;
  readonly allowRuntimeUpdates?: boolean;
  readonly secretProvider?: SecretProvider;
  readonly maxHistory?: number;
}

export class ConfigurationEngine<TConfig extends Record<string, unknown>> {
  public readonly category: ConfigCategory;
  public readonly environment: ConfigEnvironment;
  public readonly schema: ConfigSchemaDefinition<TConfig>;
  private readonly allowRuntimeUpdates: boolean;
  private readonly environmentOverrides: Partial<Record<ConfigEnvironment, Partial<TConfig>>>;
  private readonly secretProvider: SecretProvider | undefined;
  private readonly history: ConfigSnapshot<TConfig>[] = [];
  private readonly maxHistory: number;
  private readonly listeners = new Set<(snapshot: ConfigSnapshot<TConfig>) => void>();
  private currentSnapshot: ConfigSnapshot<TConfig>;

  constructor(options: ConfigurationEngineOptions<TConfig>) {
    this.category = options.category;
    this.environment = options.environment ?? 'development';
    this.schema = options.schema;
    this.allowRuntimeUpdates = options.allowRuntimeUpdates ?? true;
    this.environmentOverrides = options.environmentOverrides ?? {};
    this.secretProvider = options.secretProvider;
    this.maxHistory = Math.max(1, options.maxHistory ?? 100);

    let rawInput: Record<string, unknown> = options.initialValues
      ? { ...options.initialValues }
      : {};

    if (
      options.initialSchemaVersion &&
      options.initialSchemaVersion !== options.schema.schemaVersion
    ) {
      const migrated = migrateConfigData(
        rawInput,
        options.initialSchemaVersion,
        options.schema.schemaVersion,
        options.schema.migrations,
      );
      if (!migrated.ok) {
        throw new ConfigurationError('Failed to migrate configuration to current schema version.', {
          code: 'CONFIG_MIGRATION_FAILED',
          metadata: { issues: migrated.error },
        });
      }
      rawInput = migrated.value;
    }

    const envOverlay = this.environmentOverrides[this.environment];
    const combined = envOverlay ? deepMerge(rawInput, envOverlay) : rawInput;
    this.currentSnapshot = this.buildSnapshot(combined, 1);
    this.history.push(this.currentSnapshot);
  }

  public getSnapshot(): ConfigSnapshot<TConfig> {
    return this.currentSnapshot;
  }

  public getHistory(): readonly ConfigSnapshot<TConfig>[] {
    return [...this.history];
  }

  public get<K extends keyof TConfig>(key: K): TConfig[K] {
    return this.currentSnapshot.data[key];
  }

  public update(patch: Partial<TConfig>): ConfigSnapshot<TConfig> {
    if (!this.allowRuntimeUpdates) {
      throw new ConfigurationError(
        `Runtime configuration updates are disabled for "${this.category}".`,
        { code: 'CONFIG_IMMUTABLE' },
      );
    }
    const merged = deepMerge(this.currentSnapshot.data, patch);
    const nextSnapshot = this.buildSnapshot(merged, this.currentSnapshot.revision + 1);
    this.currentSnapshot = nextSnapshot;
    this.history.push(nextSnapshot);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    for (const listener of this.listeners) {
      try {
        listener(nextSnapshot);
      } catch {
        // Isolate subscriber failures from config updates.
      }
    }
    return nextSnapshot;
  }

  public subscribe(listener: (snapshot: ConfigSnapshot<TConfig>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public serializeSafe(space = 2): string {
    const schemaMasked = maskSchemaSecrets(
      this.currentSnapshot.data as Record<string, unknown>,
      this.schema.fields,
    );
    const redacted = redactConfigSecrets(schemaMasked);
    const payload = {
      ...this.currentSnapshot,
      data: redacted,
    };
    const result = safeJsonStringify(payload, { space, redactSensitiveKeys: true });
    if (!result.ok) {
      throw new ConfigurationError(`Failed to serialize configuration: ${result.error}`, {
        code: 'CONFIG_SERIALIZATION_FAILED',
      });
    }
    return result.value;
  }

  public async resolveSecrets(): Promise<Readonly<Record<string, unknown>>> {
    if (!this.secretProvider) {
      throw new ConfigurationError('No SecretProvider configured for secret resolution.', {
        code: 'SECRET_PROVIDER_MISSING',
      });
    }
    const resolved = await resolveSecretRefs({ ...this.currentSnapshot.data }, this.secretProvider);
    return deepFreeze(resolved);
  }

  private buildSnapshot(
    input: Record<string, unknown>,
    revision: number,
  ): ConfigSnapshot<TConfig> {
    const validated = validateConfig(this.schema, input);
    if (!validated.ok) {
      throw new ConfigurationError(
        formatValidationFailure(this.category, validated.error),
        {
          code: 'CONFIG_VALIDATION_FAILED',
          metadata: { category: this.category, issues: validated.error },
        },
      );
    }

    const frozenData = deepFreeze(validated.value);
    const snapshot: ConfigSnapshot<TConfig> = {
      id: createId('cfg'),
      category: this.category,
      environment: this.environment,
      schemaVersion: this.schema.schemaVersion,
      revision,
      createdAt: createTimestamp(),
      data: frozenData,
    };
    return Object.freeze(snapshot);
  }
}

function maskSchemaSecrets(
  data: Record<string, unknown>,
  fields: Readonly<Record<string, ConfigFieldSchema>>,
  mask = '[REDACTED]',
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (isForbiddenKey(key)) continue;
    const fieldSchema = Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined;
    if (fieldSchema?.secret && value !== undefined && value !== null) {
      out[key] = isSecretRef(value) ? { $secret: value.$secret, resolved: mask } : mask;
    } else if (fieldSchema?.children && isPlainObject(value)) {
      out[key] = maskSchemaSecrets(value, fieldSchema.children, mask);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function formatValidationFailure(
  category: ConfigCategory,
  issues: readonly ConfigValidationIssue[],
): string {
  const details = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  return `Invalid "${category}" configuration: ${details}`;
}
