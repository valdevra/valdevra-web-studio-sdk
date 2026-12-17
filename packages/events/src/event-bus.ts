import type { EventEnvelope, Logger } from '@valdevra/types';
import { createId, createTimestamp, measureExecution } from '@valdevra/utilities';
import { normalizeError } from '@valdevra/core';

export type EventHandler<TPayload = unknown> = (
  envelope: EventEnvelope<TPayload>,
) => void | Promise<void>;

export interface EventSubscriptionOptions<TPayload = unknown> {
  readonly id?: string;
  readonly priority?: number;
  readonly once?: boolean;
  readonly filter?: (envelope: EventEnvelope<TPayload>) => boolean;
}

export interface EmitOptions {
  readonly source?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface EventListenerFailure {
  readonly subscriptionId: string;
  readonly error: ReturnType<ReturnType<typeof normalizeError>['toJSON']>;
}

export interface EventDispatchResult {
  readonly envelope: EventEnvelope<unknown>;
  readonly deliveredCount: number;
  readonly failures: readonly EventListenerFailure[];
  readonly durationMs: number;
}

interface SubscriptionRecord {
  readonly id: string;
  readonly pattern: string;
  readonly priority: number;
  readonly sequence: number;
  readonly once: boolean;
  readonly handler: EventHandler<unknown>;
  readonly filter: ((envelope: EventEnvelope<unknown>) => boolean) | undefined;
}

function patternMatches(pattern: string, eventType: string): boolean {
  if (pattern === '*' || pattern === eventType) return true;
  if (pattern.endsWith(':*')) {
    const prefix = pattern.slice(0, -1);
    return eventType.startsWith(prefix);
  }
  return false;
}

export class EventBus {
  private readonly subscriptions = new Map<string, SubscriptionRecord>();
  private readonly history: EventDispatchResult[] = [];
  private readonly maxHistory: number;
  private readonly logger: Logger | undefined;
  private sequenceCounter = 0;

  constructor(options: { readonly maxHistory?: number; readonly logger?: Logger } = {}) {
    this.maxHistory = Math.max(20, options.maxHistory ?? 250);
    this.logger = options.logger;
  }

  public on<TPayload = unknown>(
    typePattern: string,
    handler: EventHandler<TPayload>,
    options: EventSubscriptionOptions<TPayload> = {},
  ): () => void {
    const id = options.id ?? createId('sub');
    const record: SubscriptionRecord = {
      id,
      pattern: typePattern,
      priority: options.priority ?? 0,
      sequence: this.sequenceCounter++,
      once: options.once ?? false,
      handler: handler as EventHandler<unknown>,
      filter: options.filter
        ? (env) => options.filter!(env as EventEnvelope<TPayload>)
        : undefined,
    };
    this.subscriptions.set(id, record);
    return () => {
      this.subscriptions.delete(id);
    };
  }

  public once<TPayload = unknown>(
    typePattern: string,
    handler: EventHandler<TPayload>,
    options: Omit<EventSubscriptionOptions<TPayload>, 'once'> = {},
  ): () => void {
    return this.on(typePattern, handler, { ...options, once: true });
  }

  public listenerCount(typePattern?: string): number {
    if (!typePattern) return this.subscriptions.size;
    let count = 0;
    for (const sub of this.subscriptions.values()) {
      if (patternMatches(sub.pattern, typePattern)) count++;
    }
    return count;
  }

  public getHistory(): readonly EventDispatchResult[] {
    return [...this.history];
  }

  public clearHistory(): void {
    this.history.length = 0;
  }

  public async emit<TPayload = unknown>(
    type: string,
    payload: TPayload,
    options: EmitOptions = {},
  ): Promise<EventDispatchResult> {
    const envelope: EventEnvelope<TPayload> = Object.freeze({
      id: createId('evt'),
      type,
      timestamp: createTimestamp(),
      source: options.source ?? 'sdk',
      payload,
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
    });

    const matching = [...this.subscriptions.values()]
      .filter((sub) => patternMatches(sub.pattern, type))
      .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.sequence - b.sequence));

    const failures: EventListenerFailure[] = [];
    let deliveredCount = 0;

    const { durationMs } = await measureExecution(async () => {
      for (const sub of matching) {
        if (!this.subscriptions.has(sub.id)) continue;
        try {
          if (sub.filter && !sub.filter(envelope)) continue;
          if (sub.once) {
            this.subscriptions.delete(sub.id);
          }
          await sub.handler(envelope);
          deliveredCount++;
        } catch (error) {
          const normalized = normalizeError(error, 'EVENT_LISTENER_FAILED');
          failures.push({
            subscriptionId: sub.id,
            error: normalized.toJSON(),
          });
          this.logger?.error(`Event listener "${sub.id}" failed on "${type}".`, normalized, {
            eventId: envelope.id,
            pattern: sub.pattern,
          });
        }
      }
    });

    const result: EventDispatchResult = {
      envelope,
      deliveredCount,
      failures,
      durationMs,
    };

    this.history.push(result);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }

    return result;
  }
}
