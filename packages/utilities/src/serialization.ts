import type { Result } from '@valdevra/types';
import { isForbiddenKey, isPlainObject } from './object.ts';
import { err, ok } from './result.ts';

export const DEFAULT_SENSITIVE_KEY_PATTERN =
  /(password|passwd|passphrase|secret|token|apiKey|api_key|credential|privateKey|private_key|authorization|cookie)/i;

export interface SafeStringifyOptions {
  readonly space?: number;
  readonly redactSensitiveKeys?: boolean;
  readonly redactionMask?: string;
}

export function safeJsonStringify(
  value: unknown,
  options: SafeStringifyOptions = {},
): Result<string, string> {
  const ancestors: object[] = [];
  const redact = options.redactSensitiveKeys ?? true;
  const mask = options.redactionMask ?? '[REDACTED]';

  try {
    const json = JSON.stringify(
      value,
      function (this: unknown, key: string, current: unknown) {
        if (key && isForbiddenKey(key)) {
          return undefined;
        }
        if (redact && key && DEFAULT_SENSITIVE_KEY_PATTERN.test(key)) {
          return mask;
        }
        if (typeof current === 'bigint') {
          return current.toString();
        }
        if (typeof current === 'object' && current !== null) {
          while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
            ancestors.pop();
          }
          if (ancestors.includes(current)) {
            return '[Circular]';
          }
          ancestors.push(current);
        }
        return current;
      },
      options.space,
    );
    return ok(json ?? 'null');
  } catch (error) {
    return err(error instanceof Error ? error.message : 'Failed to serialize value');
  }
}

export function safeJsonParse<T = unknown>(raw: string): Result<T, string> {
  if (typeof raw !== 'string') {
    return err('Input must be a JSON string');
  }
  try {
    const parsed = JSON.parse(raw, (key, value: unknown) =>
      key && isForbiddenKey(key) ? undefined : value,
    ) as T;
    return ok(parsed);
  } catch (error) {
    return err(error instanceof Error ? error.message : 'Invalid JSON syntax');
  }
}

function redactValue(value: unknown, redactionMask: string, ancestors: WeakSet<object>): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    return '[Circular]';
  }
  if (Array.isArray(value)) {
    ancestors.add(value);
    try {
      return value.map((item) => redactValue(item, redactionMask, ancestors));
    } finally {
      ancestors.delete(value);
    }
  }
  if (isPlainObject(value)) {
    ancestors.add(value);
    try {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        if (isForbiddenKey(key)) continue;
        if (DEFAULT_SENSITIVE_KEY_PATTERN.test(key)) {
          out[key] = redactionMask;
        } else {
          out[key] = redactValue(entry, redactionMask, ancestors);
        }
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  return value;
}

export function redactObject(
  input: Readonly<Record<string, unknown>>,
  redactionMask = '[REDACTED]',
): Readonly<Record<string, unknown>> {
  return redactValue(input, redactionMask, new WeakSet<object>()) as Readonly<
    Record<string, unknown>
  >;
}
