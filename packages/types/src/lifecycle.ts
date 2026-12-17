/**
 * Lifecycle state machine, disposables, and core service contracts.
 */

export type LifecycleState =
  | 'created'
  | 'configured'
  | 'initializing'
  | 'initialized'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'disposed'
  | 'failed';

export interface LifecycleTransition {
  readonly from: LifecycleState;
  readonly to: LifecycleState;
  readonly timestamp: string;
  readonly reason?: string;
}

export interface LifecycleHooks {
  onBeforeInitialize?(): void | Promise<void>;
  onAfterInitialize?(): void | Promise<void>;
  onBeforeStart?(): void | Promise<void>;
  onAfterStart?(): void | Promise<void>;
  onBeforeStop?(): void | Promise<void>;
  onAfterStop?(): void | Promise<void>;
  onDispose?(): void | Promise<void>;
  onTransition?(transition: LifecycleTransition): void;
  onError?(error: unknown, state: LifecycleState): void;
}

export interface Disposable {
  dispose(): void | Promise<void>;
}

export interface Initializable {
  initialize(): void | Promise<void>;
}

export interface Startable {
  start(): void | Promise<void>;
  stop(): void | Promise<void>;
}

export type ServiceLifetime = 'singleton' | 'scoped' | 'transient';

export interface ServiceToken<T> {
  readonly id: string;
  readonly description?: string;
  readonly __type?: T;
}
