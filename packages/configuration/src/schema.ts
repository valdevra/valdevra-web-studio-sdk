import type { ConfigValidationIssue, Result } from '@valdevra/types';
import {
  deepMerge,
  err,
  isPlainObject,
  ok,
  validateFields,
  type SimpleFieldRule,
} from '@valdevra/utilities';
import { isSecretRef } from './secrets.ts';

export type ConfigFieldSchema = SimpleFieldRule & {
  readonly description?: string;
  readonly secret?: boolean;
  readonly children?: Readonly<Record<string, ConfigFieldSchema>>;
};

export interface ConfigMigration {
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly migrate: (raw: Record<string, unknown>) => Record<string, unknown>;
}

export interface ConfigSchemaDefinition<TConfig extends Record<string, unknown>> {
  readonly schemaVersion: string;
  readonly defaults: TConfig;
  readonly fields: Readonly<Record<string, ConfigFieldSchema>>;
  readonly migrations?: readonly ConfigMigration[];
  readonly validate?: (config: TConfig) => readonly ConfigValidationIssue[];
}

export function defineConfigSchema<TConfig extends Record<string, unknown>>(
  definition: ConfigSchemaDefinition<TConfig>,
): ConfigSchemaDefinition<TConfig> {
  return definition;
}

function validateNode(
  data: Record<string, unknown>,
  fields: Readonly<Record<string, ConfigFieldSchema>>,
  prefix: string,
): ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  const flatRules: Record<string, SimpleFieldRule> = {};

  for (const [key, schema] of Object.entries(fields)) {
    const val = data[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (isSecretRef(val)) {
      if (!val.$secret.trim()) {
        issues.push({
          path,
          code: 'INVALID_SECRET_REF',
          message: `Secret reference at "${path}" must specify a non-empty "$secret" key.`,
        });
      }
      continue;
    }

    flatRules[key] = schema;
    if (schema.type === 'object' && schema.children && isPlainObject(val)) {
      issues.push(...validateNode(val, schema.children, path));
    }
  }

  issues.push(...validateFields(data, flatRules, prefix));
  return issues;
}

export function migrateConfigData(
  raw: Record<string, unknown>,
  currentVersion: string,
  targetVersion: string,
  migrations: readonly ConfigMigration[] = [],
): Result<Record<string, unknown>, ConfigValidationIssue[]> {
  let version = currentVersion;
  let working = deepMerge({}, raw);
  const visited = new Set<string>([version]);

  while (version !== targetVersion) {
    const step = migrations.find((m) => m.fromVersion === version);
    if (!step) {
      return err([
        {
          path: '$schemaVersion',
          code: 'MIGRATION_PATH_MISSING',
          message: `No configuration migration path from "${version}" to "${targetVersion}".`,
        },
      ]);
    }
    if (visited.has(step.toVersion)) {
      return err([
        {
          path: '$schemaVersion',
          code: 'MIGRATION_CYCLE',
          message: `Circular configuration migration detected at "${step.toVersion}".`,
        },
      ]);
    }
    visited.add(step.toVersion);
    working = step.migrate(working);
    version = step.toVersion;
  }

  return ok(working);
}

export function validateConfig<TConfig extends Record<string, unknown>>(
  schema: ConfigSchemaDefinition<TConfig>,
  input: Record<string, unknown>,
): Result<TConfig, ConfigValidationIssue[]> {
  const merged = deepMerge(schema.defaults, input);
  const fieldIssues = validateNode(merged, schema.fields, '');
  if (fieldIssues.length > 0) {
    return err(fieldIssues);
  }
  const customIssues = schema.validate ? [...schema.validate(merged)] : [];
  if (customIssues.length > 0) {
    return err(customIssues);
  }
  return ok(merged);
}
