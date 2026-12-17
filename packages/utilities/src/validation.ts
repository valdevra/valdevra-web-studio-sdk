import type { ConfigValidationIssue } from '@valdevra/types';
import { isPlainObject } from './object.ts';

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function assertNonEmptyString(value: unknown, fieldName: string): string {
  if (!isNonEmptyString(value)) {
    throw new Error(`Expected "${fieldName}" to be a non-empty string.`);
  }
  return value.trim();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface SimpleFieldRule {
  readonly type: FieldType;
  readonly required?: boolean;
  readonly minLength?: number;
  readonly min?: number;
  readonly max?: number;
  readonly enumValues?: readonly (string | number | boolean)[];
  readonly pattern?: RegExp;
}

export function validateFields(
  input: Record<string, unknown>,
  rules: Readonly<Record<string, SimpleFieldRule>>,
  prefix = '',
): ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];

  for (const [key, rule] of Object.entries(rules)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const value = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : undefined;

    if (value === undefined || value === null) {
      if (rule.required) {
        issues.push({ path, code: 'REQUIRED', message: `Field "${path}" is required.` });
      }
      continue;
    }

    const actualType = Array.isArray(value) ? 'array' : typeof value;
    if (actualType !== rule.type) {
      issues.push({
        path,
        code: 'INVALID_TYPE',
        message: `Field "${path}" expected ${rule.type} but received ${actualType}.`,
      });
      continue;
    }

    if (typeof value === 'string') {
      if (rule.minLength !== undefined && value.length < rule.minLength) {
        issues.push({
          path,
          code: 'MIN_LENGTH',
          message: `Field "${path}" must be at least ${rule.minLength} characters.`,
        });
      }
      if (rule.pattern) {
        if (rule.pattern.global || rule.pattern.sticky) {
          rule.pattern.lastIndex = 0;
        }
        if (!rule.pattern.test(value)) {
          issues.push({
            path,
            code: 'PATTERN_MISMATCH',
            message: `Field "${path}" does not match expected format.`,
          });
        }
      }
    }

    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        issues.push({ path, code: 'INVALID_NUMBER', message: `Field "${path}" must be finite.` });
      }
      if (rule.min !== undefined && value < rule.min) {
        issues.push({ path, code: 'MIN_VALUE', message: `Field "${path}" must be >= ${rule.min}.` });
      }
      if (rule.max !== undefined && value > rule.max) {
        issues.push({ path, code: 'MAX_VALUE', message: `Field "${path}" must be <= ${rule.max}.` });
      }
    }

    if (rule.enumValues && !rule.enumValues.includes(value as string | number | boolean)) {
      issues.push({
        path,
        code: 'INVALID_ENUM',
        message: `Field "${path}" must be one of: ${rule.enumValues.join(', ')}.`,
      });
    }
  }

  return issues;
}
