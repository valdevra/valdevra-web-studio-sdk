import { deepClone } from '@valdevra/utilities';
import type { AgentEvent } from './sessions.ts';

export type ContextSourceKind =
  | 'system_instruction'
  | 'agent_identity'
  | 'session_state'
  | 'conversation_history'
  | 'event_summary'
  | 'memory'
  | 'artifact'
  | 'knowledge'
  | 'project_file'
  | 'tool_output'
  | 'plan'
  | 'custom';

export interface ContextItem {
  readonly id: string;
  readonly kind: ContextSourceKind;
  readonly content: string;
  readonly priority: number;
  readonly pinned?: boolean;
  readonly tokens?: number;
  readonly source?: string;
  readonly expiresAtMs?: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ContextAssemblyOptions {
  readonly maxTokens: number;
  readonly nowMs?: number;
  readonly cacheKey?: string;
  readonly cacheTtlMs?: number;
  readonly compress?: (item: ContextItem, availableTokens: number) => Promise<string> | string;
}

export interface ContextAssemblyResult {
  readonly items: readonly ContextItem[];
  readonly dropped: readonly ContextItem[];
  readonly totalTokens: number;
  readonly budgetTokens: number;
  readonly warnings: readonly string[];
  readonly cacheHit: boolean;
}

export function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
}

export class ContextCache {
  private readonly store = new Map<string, CacheEntry<ContextAssemblyResult>>();
  private readonly maxEntries: number;

  constructor(options: { readonly maxEntries?: number } = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 200);
  }

  public get(key: string, nowMs = Date.now()): ContextAssemblyResult | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (nowMs >= entry.expiresAtMs) {
      this.store.delete(key);
      return undefined;
    }
    return { ...deepClone(entry.value), cacheHit: true };
  }

  public set(key: string, value: ContextAssemblyResult, ttlMs: number, nowMs = Date.now()): void {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return;
    this.store.delete(key);
    this.store.set(key, { value: deepClone(value), expiresAtMs: nowMs + ttlMs });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next();
      if (oldest.done) break;
      this.store.delete(oldest.value);
    }
  }

  public invalidate(key: string): boolean {
    return this.store.delete(key);
  }

  public invalidateByPrefix(prefix: string): number {
    let removed = 0;
    for (const key of [...this.store.keys()]) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public clear(): void {
    this.store.clear();
  }
}

export interface CompactedEventsResult {
  readonly kept: readonly AgentEvent[];
  readonly summary: string;
  readonly compactedCount: number;
}

const PINNED_EVENT_TYPES = new Set<AgentEvent['type']>([
  'approval_requested',
  'approval_resolved',
  'error',
  'agent_failed',
]);

/**
 * Budget-aware context assembly, caching, compression hook, and event compaction.
 * Pinned items are never silently dropped; if pinned items exceed budget, a warning is surfaced.
 */
export class ContextManager {
  private readonly cache: ContextCache;

  constructor(options: { readonly cache?: ContextCache } = {}) {
    this.cache = options.cache ?? new ContextCache();
  }

  public async assemble(
    items: readonly ContextItem[],
    options: ContextAssemblyOptions,
  ): Promise<ContextAssemblyResult> {
    const nowMs = options.nowMs ?? Date.now();
    if (options.cacheKey) {
      const cached = this.cache.get(options.cacheKey, nowMs);
      if (cached) return cached;
    }

    const budget = Number.isFinite(options.maxTokens) ? Math.max(0, Math.floor(options.maxTokens)) : 0;
    const resolveTokens = (item: ContextItem): number =>
      item.tokens !== undefined && Number.isFinite(item.tokens) && item.tokens >= 0
        ? Math.floor(item.tokens)
        : estimateTokenCount(item.content);
    const warnings: string[] = [];
    const active = items.filter((item) => item.expiresAtMs === undefined || item.expiresAtMs > nowMs);
    const pinned = active.filter((item) => item.pinned).sort((a, b) => b.priority - a.priority);
    const flexible = active.filter((item) => !item.pinned).sort((a, b) => b.priority - a.priority);

    const selected: ContextItem[] = [];
    const dropped: ContextItem[] = [];
    let usedTokens = 0;

    for (const item of pinned) {
      const tokens = resolveTokens(item);
      selected.push({ ...item, tokens });
      usedTokens += tokens;
    }

    if (usedTokens > budget && pinned.length > 0) {
      warnings.push(
        `Pinned context items (${usedTokens} tokens) exceed budget (${budget} tokens); all pinned items were preserved.`,
      );
    }

    for (const item of flexible) {
      const tokens = resolveTokens(item);
      const remaining = budget - usedTokens;
      if (tokens <= remaining) {
        selected.push({ ...item, tokens });
        usedTokens += tokens;
        continue;
      }
      if (options.compress && remaining >= 8) {
        const compressedText = await options.compress(item, remaining);
        const compressedTokens = estimateTokenCount(compressedText);
        if (compressedTokens <= remaining) {
          selected.push({
            ...item,
            content: compressedText,
            tokens: compressedTokens,
            metadata: { ...(item.metadata ?? {}), compressed: true },
          });
          usedTokens += compressedTokens;
          continue;
        }
      }
      dropped.push(item);
    }

    const result: ContextAssemblyResult = {
      items: selected,
      dropped,
      totalTokens: usedTokens,
      budgetTokens: budget,
      warnings,
      cacheHit: false,
    };

    if (options.cacheKey && options.cacheTtlMs && options.cacheTtlMs > 0) {
      this.cache.set(options.cacheKey, result, options.cacheTtlMs, nowMs);
    }

    return result;
  }

  public compactEvents(
    events: readonly AgentEvent[],
    options: { readonly keepRecent?: number; readonly pinnedIds?: readonly string[] } = {},
  ): CompactedEventsResult {
    const keepRecent = Math.max(1, options.keepRecent ?? 20);
    if (events.length <= keepRecent) {
      return { kept: events, summary: '', compactedCount: 0 };
    }
    const pinnedSet = new Set(options.pinnedIds ?? []);
    const cutoff = events.length - keepRecent;
    const preservedEarly: AgentEvent[] = [];
    const compacted: AgentEvent[] = [];

    for (let i = 0; i < cutoff; i++) {
      const ev = events[i]!;
      if (pinnedSet.has(ev.id) || PINNED_EVENT_TYPES.has(ev.type)) {
        preservedEarly.push(ev);
      } else {
        compacted.push(ev);
      }
    }

    const counts = new Map<string, number>();
    for (const ev of compacted) {
      counts.set(ev.type, (counts.get(ev.type) ?? 0) + 1);
    }
    const breakdown = [...counts.entries()]
      .map(([type, count]) => `${type}: ${count}`)
      .join(', ');
    const summary =
      compacted.length > 0
        ? `Compacted ${compacted.length} earlier event(s) (${breakdown}).`
        : '';

    return {
      kept: [...preservedEarly, ...events.slice(cutoff)],
      summary,
      compactedCount: compacted.length,
    };
  }

  public invalidateCache(keyOrPrefix?: string, byPrefix = false): void {
    if (!keyOrPrefix) {
      this.cache.clear();
    } else if (byPrefix) {
      this.cache.invalidateByPrefix(keyOrPrefix);
    } else {
      this.cache.invalidate(keyOrPrefix);
    }
  }
}
