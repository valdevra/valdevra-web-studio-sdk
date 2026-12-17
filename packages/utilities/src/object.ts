export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === null || proto === Object.prototype;
}

export function deepFreeze<T>(value: T, seen = new WeakSet<object>()): Readonly<T> {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Object.isFrozen(value) || seen.has(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    seen.add(value);
    for (const item of value) {
      deepFreeze(item, seen);
    }
    return Object.freeze(value);
  }
  if (isPlainObject(value)) {
    seen.add(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key], seen);
    }
    return Object.freeze(value);
  }
  return value;
}

function cloneMergeValue(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    seen.set(value, copy);
    for (const item of value) {
      copy.push(cloneMergeValue(item, seen));
    }
    return copy;
  }
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    seen.set(value, copy);
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      copy[key] = cloneMergeValue(value[key], seen);
    }
    return copy;
  }
  return value;
}

export function deepMerge<T extends Record<string, unknown>>(
  base: T,
  ...overrides: ReadonlyArray<Partial<Record<string, unknown>> | undefined>
): T {
  const result: Record<string, unknown> = {};

  for (const key of Object.keys(base)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const val = base[key];
    result[key] = isPlainObject(val)
      ? deepMerge(val)
      : Array.isArray(val)
        ? cloneMergeValue(val)
        : val;
  }

  for (const source of overrides) {
    if (!source || !isPlainObject(source)) continue;
    for (const key of Object.keys(source)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const incoming = source[key];
      if (incoming === undefined) continue;
      const existing = result[key];
      if (isPlainObject(existing) && isPlainObject(incoming)) {
        result[key] = deepMerge(existing, incoming);
      } else if (isPlainObject(incoming)) {
        result[key] = deepMerge({}, incoming);
      } else if (Array.isArray(incoming)) {
        result[key] = cloneMergeValue(incoming);
      } else {
        result[key] = incoming;
      }
    }
  }

  return result as T;
}

export function omitKeys<T extends Record<string, unknown>, K extends keyof T>(
  obj: T,
  keys: readonly K[],
): Omit<T, K> {
  const exclude = new Set<string>(keys as readonly string[]);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (!exclude.has(key) && !FORBIDDEN_KEYS.has(key)) {
      out[key] = obj[key];
    }
  }
  return out as Omit<T, K>;
}

export function pickKeys<T extends Record<string, unknown>, K extends keyof T>(
  obj: T,
  keys: readonly K[],
): Pick<T, K> {
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const k = String(key);
    if (!FORBIDDEN_KEYS.has(k) && Object.prototype.hasOwnProperty.call(obj, k)) {
      out[k] = obj[k];
    }
  }
  return out as Pick<T, K>;
}

export function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (typeof globalThis.structuredClone === 'function') {
    return globalThis.structuredClone(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepClone(item)) as unknown as T;
  }
  if (isPlainObject(value)) {
    const cloned: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (!FORBIDDEN_KEYS.has(key)) {
        cloned[key] = deepClone(value[key]);
      }
    }
    return cloned as T;
  }
  return value;
}
