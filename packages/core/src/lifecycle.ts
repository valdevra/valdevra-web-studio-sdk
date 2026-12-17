import type {
  LifecycleHooks,
  LifecycleState,
  LifecycleTransition,
} from '@valdevra/types';
import { createTimestamp } from '@valdevra/utilities';
import { LifecycleError } from './errors.ts';

export const ALLOWED_TRANSITIONS: Readonly<Record<LifecycleState, readonly LifecycleState[]>> = {
  created: ['configured', 'initializing', 'disposed', 'failed'],
  configured: ['initializing', 'disposed', 'failed'],
  initializing: ['initialized', 'failed'],
  initialized: ['starting', 'stopping', 'disposed', 'failed'],
  starting: ['running', 'failed'],
  running: ['stopping', 'failed'],
  stopping: ['stopped', 'failed'],
  stopped: ['starting', 'disposed', 'failed'],
  disposed: [],
  failed: ['disposed', 'configured'],
};

export class LifecycleManager {
  private currentState: LifecycleState = 'created';
  private readonly history: LifecycleTransition[] = [];
  private readonly maxHistory: number;
  private readonly listeners = new Set<(transition: LifecycleTransition) => void>();
  private readonly hooks: LifecycleHooks;

  constructor(hooks: LifecycleHooks = {}, options: { readonly maxHistory?: number } = {}) {
    this.hooks = hooks;
    this.maxHistory = Math.max(10, options.maxHistory ?? 200);
  }

  public get state(): LifecycleState {
    return this.currentState;
  }

  public get transitions(): readonly LifecycleTransition[] {
    return [...this.history];
  }

  public onTransition(listener: (transition: LifecycleTransition) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public canTransitionTo(next: LifecycleState): boolean {
    return ALLOWED_TRANSITIONS[this.currentState]?.includes(next) ?? false;
  }

  public configure(reason = 'Configuration applied'): void {
    this.transitionTo('configured', reason);
  }

  public async initialize(): Promise<void> {
    if (this.currentState === 'initialized' || this.currentState === 'running') {
      return;
    }
    this.transitionTo('initializing', 'Beginning initialization');
    try {
      await this.hooks.onBeforeInitialize?.();
      await this.hooks.onAfterInitialize?.();
      this.transitionTo('initialized', 'Initialization completed');
    } catch (error) {
      this.fail(error, 'Initialization failed');
      throw error;
    }
  }

  public async start(): Promise<void> {
    if (this.currentState === 'running') {
      return;
    }
    if (this.currentState === 'created' || this.currentState === 'configured') {
      await this.initialize();
    }
    this.transitionTo('starting', 'Beginning startup');
    try {
      await this.hooks.onBeforeStart?.();
      await this.hooks.onAfterStart?.();
      this.transitionTo('running', 'Startup completed');
    } catch (error) {
      this.fail(error, 'Startup failed');
      throw error;
    }
  }

  public async stop(): Promise<void> {
    if (this.currentState === 'stopped' || this.currentState === 'disposed') {
      return;
    }
    this.transitionTo('stopping', 'Beginning graceful shutdown');
    try {
      await this.hooks.onBeforeStop?.();
      await this.hooks.onAfterStop?.();
      this.transitionTo('stopped', 'Shutdown completed');
    } catch (error) {
      this.fail(error, 'Shutdown failed');
      throw error;
    }
  }

  public async dispose(): Promise<void> {
    if (this.currentState === 'disposed') {
      return;
    }
    try {
      if (this.currentState === 'running') {
        await this.stop();
      }
      await this.hooks.onDispose?.();
      this.transitionTo('disposed', 'Instance disposed');
    } catch (error) {
      this.fail(error, 'Disposal failed');
      throw error;
    } finally {
      this.listeners.clear();
    }
  }

  public fail(error: unknown, reason?: string): void {
    const failedState = this.currentState;
    if (failedState !== 'disposed' && failedState !== 'failed') {
      this.recordTransition('failed', reason ?? (error instanceof Error ? error.message : 'Failure'));
    }
    this.hooks.onError?.(error, failedState);
  }

  private transitionTo(next: LifecycleState, reason?: string): void {
    if (!this.canTransitionTo(next)) {
      throw new LifecycleError(
        `Invalid lifecycle transition from "${this.currentState}" to "${next}".`,
        {
          code: 'INVALID_LIFECYCLE_TRANSITION',
          metadata: { from: this.currentState, to: next },
        },
      );
    }
    this.recordTransition(next, reason);
  }

  private recordTransition(next: LifecycleState, reason?: string): void {
    const transition: LifecycleTransition = {
      from: this.currentState,
      to: next,
      timestamp: createTimestamp(),
      ...(reason !== undefined ? { reason } : {}),
    };
    this.currentState = next;
    this.history.push(transition);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    this.hooks.onTransition?.(transition);
    for (const listener of this.listeners) {
      try {
        listener(transition);
      } catch {
        // Isolate observer errors from state transitions.
      }
    }
  }
}
