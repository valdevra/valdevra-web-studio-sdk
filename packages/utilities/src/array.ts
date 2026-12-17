/**
 * Tree-shakeable pure array transformation helpers.
 */

export function uniqueBy<T, TKey>(
  items: readonly T[],
  selector: (item: T, index: number) => TKey,
): T[] {
  const seen = new Set<TKey>();
  const result: T[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const key = selector(item, index);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(item);
    }
  }
  return result;
}

export function groupBy<T, TKey extends PropertyKey>(
  items: readonly T[],
  selector: (item: T, index: number) => TKey,
): Record<TKey, T[]> {
  const groups = Object.create(null) as Record<TKey, T[]>;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const key = selector(item, index);
    const bucket = groups[key];
    if (bucket) {
      bucket.push(item);
    } else {
      groups[key] = [item];
    }
  }
  return groups;
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const normalized = Math.floor(size);
  if (normalized < 1 || !Number.isFinite(size)) {
    throw new Error(`Chunk size must be a positive integer >= 1, received ${size}.`);
  }
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += normalized) {
    result.push(items.slice(index, index + normalized));
  }
  return result;
}

export function partition<T>(
  items: readonly T[],
  predicate: (item: T, index: number) => boolean,
): readonly [readonly T[], readonly T[]] {
  const matched: T[] = [];
  const unmatched: T[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (predicate(item, index)) {
      matched.push(item);
    } else {
      unmatched.push(item);
    }
  }
  return [matched, unmatched];
}
