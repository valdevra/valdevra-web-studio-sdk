import type { Disposable, ServiceLifetime, ServiceToken } from '@valdevra/types';
import { DependencyError } from './errors.ts';

export function createServiceToken<T>(id: string, description?: string): ServiceToken<T> {
  if (!id.trim()) {
    throw new DependencyError('ServiceToken id must be non-empty.', {
      code: 'INVALID_SERVICE_TOKEN',
    });
  }
  return {
    id: id.trim(),
    ...(description !== undefined ? { description } : {}),
  };
}

export interface ServiceResolverContext {
  resolve<T>(token: ServiceToken<T>): T;
  has<T>(token: ServiceToken<T>): boolean;
}

export interface ServiceRegistration<T = unknown> {
  readonly token: ServiceToken<T>;
  readonly lifetime: ServiceLifetime;
  readonly dependencies: readonly ServiceToken<unknown>[];
  readonly factory: (ctx: ServiceResolverContext) => T;
  readonly dispose?: (instance: T) => void | Promise<void>;
}

export interface RegisterServiceOptions<T> {
  readonly lifetime?: ServiceLifetime;
  readonly dependencies?: readonly ServiceToken<unknown>[];
  readonly allowReplace?: boolean;
  readonly dispose?: (instance: T) => void | Promise<void>;
}

function isDisposable(value: unknown): value is Disposable {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dispose' in value &&
    typeof (value as Disposable).dispose === 'function'
  );
}

export class ServiceScope implements ServiceResolverContext {
  private readonly scopedInstances = new Map<string, unknown>();
  private readonly disposalOrder: string[] = [];
  private disposed = false;
  private readonly registry: ServiceRegistry;

  constructor(registry: ServiceRegistry) {
    this.registry = registry;
  }

  public has<T>(token: ServiceToken<T>): boolean {
    return this.registry.has(token);
  }

  public resolve<T>(token: ServiceToken<T>): T {
    if (this.disposed) {
      throw new DependencyError(`Cannot resolve "${token.id}" from a disposed ServiceScope.`, {
        code: 'SCOPE_DISPOSED',
      });
    }
    return this.registry.resolveInternal(token, this.scopedInstances, this.disposalOrder, []);
  }

  public async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.registry.disposeInstances(this.scopedInstances, this.disposalOrder);
  }
}

export class ServiceRegistry implements ServiceResolverContext {
  private readonly registrations = new Map<string, ServiceRegistration<unknown>>();
  private readonly singletons = new Map<string, unknown>();
  private readonly singletonOrder: string[] = [];

  public register<T>(
    token: ServiceToken<T>,
    factory: (ctx: ServiceResolverContext) => T,
    options: RegisterServiceOptions<T> = {},
  ): this {
    if (this.registrations.has(token.id) && !options.allowReplace) {
      throw new DependencyError(
        `Service "${token.id}" is already registered. Pass allowReplace: true to replace it.`,
        { code: 'SERVICE_ALREADY_REGISTERED', metadata: { serviceId: token.id } },
      );
    }

    if (options.allowReplace && this.singletons.has(token.id)) {
      this.singletons.delete(token.id);
      const orderIdx = this.singletonOrder.indexOf(token.id);
      if (orderIdx !== -1) {
        this.singletonOrder.splice(orderIdx, 1);
      }
    }

    const registration: ServiceRegistration<T> = {
      token,
      lifetime: options.lifetime ?? 'singleton',
      dependencies: options.dependencies ?? [],
      factory,
      ...(options.dispose !== undefined ? { dispose: options.dispose } : {}),
    };

    this.registrations.set(token.id, registration as ServiceRegistration<unknown>);
    return this;
  }

  public registerValue<T>(
    token: ServiceToken<T>,
    value: T,
    options: { readonly allowReplace?: boolean; readonly dispose?: (instance: T) => void | Promise<void> } = {},
  ): this {
    return this.register(token, () => value, {
      lifetime: 'singleton',
      ...(options.allowReplace !== undefined ? { allowReplace: options.allowReplace } : {}),
      ...(options.dispose !== undefined ? { dispose: options.dispose } : {}),
    });
  }

  public has<T>(token: ServiceToken<T>): boolean {
    return this.registrations.has(token.id);
  }

  public listRegistrations(): readonly ServiceRegistration<unknown>[] {
    return Array.from(this.registrations.values());
  }

  public resolve<T>(token: ServiceToken<T>): T {
    return this.resolveInternal(token, undefined, undefined, []);
  }

  public createScope(): ServiceScope {
    return new ServiceScope(this);
  }

  public getStartupOrder(): readonly string[] {
    const visited = new Set<string>();
    const active = new Set<string>();
    const order: string[] = [];

    const visit = (id: string, stack: string[]): void => {
      if (visited.has(id)) return;
      if (active.has(id)) {
        const cycleStart = stack.indexOf(id);
        const cycle = [...stack.slice(cycleStart), id].join(' -> ');
        throw new DependencyError(`Circular service dependency detected: ${cycle}`, {
          code: 'CIRCULAR_DEPENDENCY',
          metadata: { cycle },
        });
      }

      const reg = this.registrations.get(id);
      if (!reg) {
        throw new DependencyError(`Missing service registration for "${id}".`, {
          code: 'SERVICE_NOT_REGISTERED',
          metadata: { serviceId: id },
        });
      }

      active.add(id);
      for (const dep of reg.dependencies) {
        visit(dep.id, [...stack, id]);
      }
      active.delete(id);
      visited.add(id);
      order.push(id);
    };

    for (const id of this.registrations.keys()) {
      visit(id, []);
    }

    return order;
  }

  public validateGraph(): void {
    this.getStartupOrder();
  }

  public async disposeAll(): Promise<void> {
    await this.disposeInstances(this.singletons, this.singletonOrder);
  }

  public resolveInternal<T>(
    token: ServiceToken<T>,
    scopedInstances: Map<string, unknown> | undefined,
    scopedOrder: string[] | undefined,
    resolutionStack: string[],
  ): T {
    if (resolutionStack.includes(token.id)) {
      const cycleStart = resolutionStack.indexOf(token.id);
      const cycle = [...resolutionStack.slice(cycleStart), token.id].join(' -> ');
      throw new DependencyError(`Circular service dependency detected: ${cycle}`, {
        code: 'CIRCULAR_DEPENDENCY',
        metadata: { cycle },
      });
    }

    const registration = this.registrations.get(token.id);
    if (!registration) {
      throw new DependencyError(`Service "${token.id}" is not registered.`, {
        code: 'SERVICE_NOT_REGISTERED',
        metadata: { serviceId: token.id },
      });
    }

    if (registration.lifetime === 'singleton') {
      if (this.singletons.has(token.id)) {
        return this.singletons.get(token.id) as T;
      }
    } else if (registration.lifetime === 'scoped') {
      if (!scopedInstances) {
        throw new DependencyError(
          `Scoped service "${token.id}" must be resolved inside a ServiceScope.`,
          { code: 'SCOPED_SERVICE_OUTSIDE_SCOPE', metadata: { serviceId: token.id } },
        );
      }
      if (scopedInstances.has(token.id)) {
        return scopedInstances.get(token.id) as T;
      }
    }

    const nextStack = [...resolutionStack, token.id];
    const depScopedInstances = registration.lifetime === 'singleton' ? undefined : scopedInstances;
    const depScopedOrder = registration.lifetime === 'singleton' ? undefined : scopedOrder;
    const context: ServiceResolverContext = {
      has: <U>(depToken: ServiceToken<U>) => this.has(depToken),
      resolve: <U>(depToken: ServiceToken<U>) =>
        this.resolveInternal(depToken, depScopedInstances, depScopedOrder, nextStack),
    };

    const instance = registration.factory(context) as T;

    if (registration.lifetime === 'singleton') {
      this.singletons.set(token.id, instance);
      this.singletonOrder.push(token.id);
    } else if (registration.lifetime === 'scoped' && scopedInstances && scopedOrder) {
      scopedInstances.set(token.id, instance);
      scopedOrder.push(token.id);
    }

    return instance;
  }

  public async disposeInstances(
    instances: Map<string, unknown>,
    order: string[],
  ): Promise<void> {
    const reverseOrder = [...order].reverse();
    const errors: unknown[] = [];

    for (const id of reverseOrder) {
      const instance = instances.get(id);
      const reg = this.registrations.get(id);
      if (instance === undefined) continue;
      try {
        if (reg?.dispose) {
          await reg.dispose(instance);
        } else if (isDisposable(instance)) {
          await (instance as Disposable).dispose();
        }
      } catch (error) {
        errors.push(error);
      } finally {
        instances.delete(id);
      }
    }

    order.length = 0;

    if (errors.length > 0) {
      throw new DependencyError(`One or more services failed during disposal (${errors.length}).`, {
        code: 'SERVICE_DISPOSAL_FAILED',
        cause: errors[0],
      });
    }
  }
}
