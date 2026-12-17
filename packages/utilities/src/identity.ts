import type { Brand, ResourceRef, TimestampIso } from '@valdevra/types';

const ID_PATTERN = /^(?:[a-z][a-z0-9]{1,15}_)?[a-zA-Z0-9][a-zA-Z0-9_-]{3,63}$/;
const PREFIX_PATTERN = /^[a-z][a-z0-9]{1,15}$/;

function generateRandomSegment(): string {
  const globalCrypto = globalThis.crypto;
  if (globalCrypto && typeof globalCrypto.randomUUID === 'function') {
    return globalCrypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  if (globalCrypto && typeof globalCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    globalCrypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 10);
  return `${ts}${rand}`;
}

export function createId<TBrand extends string = string>(
  prefix?: string,
): Brand<string, TBrand> {
  const segment = generateRandomSegment();
  if (prefix !== undefined) {
    if (!PREFIX_PATTERN.test(prefix)) {
      throw new Error(
        `Invalid ID prefix "${prefix}". Expected lowercase alphanumeric starting with a letter (2-16 chars).`,
      );
    }
    return `${prefix}_${segment}` as Brand<string, TBrand>;
  }
  return segment as Brand<string, TBrand>;
}

export function isValidId(value: unknown, expectedPrefix?: string): value is string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) {
    return false;
  }
  if (expectedPrefix !== undefined) {
    return value.startsWith(`${expectedPrefix}_`);
  }
  return true;
}

export function createTimestamp(date: Date = new Date()): TimestampIso {
  return date.toISOString() as TimestampIso;
}

export function createResourceRef(
  kind: string,
  id: string,
  options?: { readonly namespace?: string; readonly version?: string },
): ResourceRef {
  if (!kind.trim()) {
    throw new Error('ResourceRef kind must be a non-empty string.');
  }
  if (!isValidId(id)) {
    throw new Error(`Invalid ResourceRef id "${id}".`);
  }
  return {
    kind: kind.trim(),
    id,
    ...(options?.namespace ? { namespace: options.namespace.trim() } : {}),
    ...(options?.version ? { version: options.version.trim() } : {}),
  };
}

export function formatResourceRef(ref: ResourceRef): string {
  const ns = ref.namespace ? `${ref.namespace}/` : '';
  const ver = ref.version ? `@${ref.version}` : '';
  return `${ref.kind}:${ns}${ref.id}${ver}`;
}
