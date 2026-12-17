import type { SecretReference } from '@valdevra/types';
import { isForbiddenKey, isPlainObject } from '@valdevra/utilities';
import { ValidationError, redactSensitiveData } from '@valdevra/core';

export interface SecretProvider {
  readonly name: string;
  getSecret(key: string): Promise<string | undefined>;
  hasSecret(key: string): Promise<boolean>;
}

export class InMemorySecretProvider implements SecretProvider {
  public readonly name = 'memory';
  private readonly store = new Map<string, string>();

  constructor(initialSecrets: Readonly<Record<string, string>> = {}) {
    for (const [k, v] of Object.entries(initialSecrets)) {
      this.store.set(k, v);
    }
  }

  public setSecret(key: string, value: string): void {
    this.store.set(key, value);
  }

  public async getSecret(key: string): Promise<string | undefined> {
    return this.store.get(key);
  }

  public async hasSecret(key: string): Promise<boolean> {
    return this.store.has(key);
  }
}

export function createSecretRef(key: string, provider?: string, version?: string): SecretReference {
  if (!key.trim()) {
    throw new ValidationError('SecretReference key must be non-empty.', {
      code: 'INVALID_SECRET_REF',
    });
  }
  return {
    $secret: key.trim(),
    ...(provider !== undefined ? { provider } : {}),
    ...(version !== undefined ? { version } : {}),
  };
}

export function isSecretRef(value: unknown): value is SecretReference {
  return isPlainObject(value) && typeof (value as Record<string, unknown>)['$secret'] === 'string';
}

export function redactConfigSecrets<T extends Record<string, unknown>>(config: T): Record<string, unknown> {
  return redactSensitiveData(config) as Record<string, unknown>;
}

async function resolveSecretValue(value: unknown, provider: SecretProvider): Promise<unknown> {
  if (isSecretRef(value)) {
    return provider.getSecret(value.$secret);
  }
  if (Array.isArray(value)) {
    return Promise.all(value.map((item) => resolveSecretValue(item, provider)));
  }
  if (isPlainObject(value)) {
    return resolveSecretRefs(value, provider);
  }
  return value;
}

export async function resolveSecretRefs(
  config: Record<string, unknown>,
  provider: SecretProvider,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (isForbiddenKey(key)) continue;
    out[key] = await resolveSecretValue(value, provider);
  }
  return out;
}
