import type {
  InstanceId,
  LifecycleHooks,
  LifecycleState,
  LifecycleTransition,
  LogLevel,
  LogTransport,
  Logger,
  ServiceToken,
} from '@valdevra/types';
import { createId } from '@valdevra/utilities';
import { ServiceRegistry, ServiceScope, createServiceToken } from './di.ts';
import { LifecycleManager } from './lifecycle.ts';
import { MemoryLogTransport, StructuredLogger } from './logging.ts';

export const STUDIO_LOGGER_TOKEN = createServiceToken<Logger>('valdevra.core.logger', 'Root SDK logger');
export const STUDIO_REGISTRY_TOKEN = createServiceToken<ServiceRegistry>(
  'valdevra.core.registry',
  'Root service registry',
);

export interface StudioOptions {
  readonly name?: string;
  readonly logLevel?: LogLevel;
  readonly transports?: readonly LogTransport[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly hooks?: LifecycleHooks;
}

export class StudioInstance {
  public readonly id: InstanceId;
  public readonly name: string;
  public readonly metadata: Readonly<Record<string, unknown>>;
  public readonly registry: ServiceRegistry;
  public readonly lifecycle: LifecycleManager;
  public readonly logger: Logger;
  public readonly logBuffer: MemoryLogTransport;

  constructor(options: StudioOptions = {}) {
    this.id = createId<'InstanceId'>('studio');
    this.name = options.name?.trim() || 'Valdevra Web Studio';
    this.metadata = Object.freeze({ ...(options.metadata ?? {}) });
    this.logBuffer = new MemoryLogTransport(250);
    const transports = options.transports ? [...options.transports, this.logBuffer] : [this.logBuffer];

    this.logger = new StructuredLogger({
      level: options.logLevel ?? 'info',
      namespace: 'studio',
      correlationId: this.id,
      transports,
    });

    this.registry = new ServiceRegistry();
    this.registry.registerValue(STUDIO_LOGGER_TOKEN, this.logger);
    this.registry.registerValue(STUDIO_REGISTRY_TOKEN, this.registry);

    this.lifecycle = new LifecycleManager({
      ...options.hooks,
      onBeforeInitialize: async () => {
        this.registry.validateGraph();
        await options.hooks?.onBeforeInitialize?.();
      },
      onTransition: (transition: LifecycleTransition) => {
        this.logger.info(`Lifecycle transition: ${transition.from} -> ${transition.to}`, {
          from: transition.from,
          to: transition.to,
          reason: transition.reason,
        });
        options.hooks?.onTransition?.(transition);
      },
      onDispose: async () => {
        await options.hooks?.onDispose?.();
        await this.registry.disposeAll();
      },
    });
  }

  public get state(): LifecycleState {
    return this.lifecycle.state;
  }

  public configure(): this {
    this.lifecycle.configure('Studio instance configured');
    return this;
  }

  public async initialize(): Promise<this> {
    await this.lifecycle.initialize();
    return this;
  }

  public async start(): Promise<this> {
    await this.lifecycle.start();
    return this;
  }

  public async stop(): Promise<this> {
    await this.lifecycle.stop();
    return this;
  }

  public async dispose(): Promise<void> {
    await this.lifecycle.dispose();
  }

  public resolve<T>(token: ServiceToken<T>): T {
    return this.registry.resolve(token);
  }

  public createScope(): ServiceScope {
    return this.registry.createScope();
  }
}

export function createStudio(options?: StudioOptions): StudioInstance {
  return new StudioInstance(options);
}
