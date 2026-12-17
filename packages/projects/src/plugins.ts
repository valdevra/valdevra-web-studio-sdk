import type { Logger } from '@valdevra/types';
import { createTimestamp, withTimeout } from '@valdevra/utilities';
import { DependencyError, OperationalError, normalizeError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import { STANDARD_HOOK_POINTS, type EventBus, type HookManager } from '@valdevra/events';

export interface PluginExecutionContext {
  readonly projectId: string;
  readonly pluginId: string;
  readonly pluginPrincipal: SecurityPrincipal;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface PluginDefinition<TInput = unknown, TOutput = unknown> {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly dependencies?: readonly string[];
  readonly permissions: readonly string[];
  readonly timeoutMs?: number;
  execute(input: TInput, context: PluginExecutionContext): Promise<TOutput> | TOutput;
}

export interface InstalledPluginState {
  readonly pluginId: string;
  readonly projectId: string;
  readonly version: string;
  readonly active: boolean;
  readonly config: Readonly<Record<string, unknown>>;
  readonly installedAt: string;
  readonly updatedAt: string;
}

export interface PluginRunResult<TOutput = unknown> {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly projectId: string;
  readonly output?: TOutput;
  readonly error?: ReturnType<OperationalError['toJSON']>;
}

export class PluginHost {
  private readonly plugins = new Map<string, PluginDefinition<unknown, unknown>>();
  private readonly projectInstalls = new Map<string, Map<string, InstalledPluginState>>();
  private readonly authorization: AuthorizationEngine;
  private readonly events: EventBus | undefined;
  private readonly hooks: HookManager | undefined;
  private readonly logger: Logger | undefined;

  constructor(options: {
    readonly authorization: AuthorizationEngine;
    readonly events?: EventBus;
    readonly hooks?: HookManager;
    readonly logger?: Logger;
  }) {
    this.authorization = options.authorization;
    this.events = options.events;
    this.hooks = options.hooks;
    this.logger = options.logger;
  }

  public register<TInput = unknown, TOutput = unknown>(
    plugin: PluginDefinition<TInput, TOutput>,
  ): void {
    this.plugins.set(plugin.id, plugin as PluginDefinition<unknown, unknown>);
  }

  public async install(
    projectId: string,
    pluginId: string,
    actor: SecurityPrincipal,
    config: Readonly<Record<string, unknown>> = {},
  ): Promise<InstalledPluginState> {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'plugin',
      action: 'install',
      projectId,
      resourceId: pluginId,
    });
    const def = this.plugins.get(pluginId);
    if (!def) {
      throw new OperationalError(`Plugin "${pluginId}" is not registered.`, {
        code: 'PLUGIN_NOT_FOUND',
      });
    }

    let installed = this.projectInstalls.get(projectId);
    if (!installed) {
      installed = new Map();
      this.projectInstalls.set(projectId, installed);
    }

    for (const dep of def.dependencies ?? []) {
      if (!installed.has(dep)) {
        throw new DependencyError(
          `Plugin "${pluginId}" requires plugin "${dep}" to be installed on "${projectId}".`,
          { code: 'PLUGIN_DEPENDENCY_MISSING', metadata: { pluginId, dependency: dep } },
        );
      }
    }

    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PLUGIN.BEFORE_INSTALL,
        { projectId, pluginId, config },
        { principal: actor, projectId, resourceId: pluginId, stopOnError: true },
      );
    }

    const now = createTimestamp();
    const state: InstalledPluginState = {
      pluginId,
      projectId,
      version: def.version,
      active: true,
      config: Object.freeze({ ...config }),
      installedAt: now,
      updatedAt: now,
    };
    installed.set(pluginId, state);
    await this.events?.emit('plugin:installed', state, { source: '@valdevra/projects' });
    return state;
  }

  public activate(projectId: string, pluginId: string, actor: SecurityPrincipal): InstalledPluginState {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'plugin',
      action: 'install',
      projectId,
      resourceId: pluginId,
    });
    const state = this.requireInstalled(projectId, pluginId);
    const next: InstalledPluginState = { ...state, active: true, updatedAt: createTimestamp() };
    this.projectInstalls.get(projectId)!.set(pluginId, next);
    return next;
  }

  public deactivate(projectId: string, pluginId: string, actor: SecurityPrincipal): InstalledPluginState {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'plugin',
      action: 'install',
      projectId,
      resourceId: pluginId,
    });
    const state = this.requireInstalled(projectId, pluginId);
    const next: InstalledPluginState = { ...state, active: false, updatedAt: createTimestamp() };
    this.projectInstalls.get(projectId)!.set(pluginId, next);
    return next;
  }

  public update<TInput = unknown, TOutput = unknown>(
    projectId: string,
    plugin: PluginDefinition<TInput, TOutput>,
    actor: SecurityPrincipal,
  ): InstalledPluginState {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'plugin',
      action: 'install',
      projectId,
      resourceId: plugin.id,
    });
    const current = this.requireInstalled(projectId, plugin.id);
    this.register(plugin);
    const next: InstalledPluginState = {
      ...current,
      version: plugin.version,
      updatedAt: createTimestamp(),
    };
    this.projectInstalls.get(projectId)!.set(plugin.id, next);
    return next;
  }

  public async uninstall(
    projectId: string,
    pluginId: string,
    actor: SecurityPrincipal,
  ): Promise<boolean> {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'plugin',
      action: 'install',
      projectId,
      resourceId: pluginId,
    });
    const installed = this.projectInstalls.get(projectId);
    if (!installed?.has(pluginId)) return false;

    for (const otherId of installed.keys()) {
      if (otherId === pluginId) continue;
      const otherDef = this.plugins.get(otherId);
      if (otherDef?.dependencies?.includes(pluginId)) {
        throw new DependencyError(
          `Cannot uninstall plugin "${pluginId}" while dependent plugin "${otherId}" is installed.`,
          { code: 'PLUGIN_IN_USE', metadata: { pluginId, dependent: otherId } },
        );
      }
    }

    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PLUGIN.BEFORE_REMOVE,
        { projectId, pluginId },
        { principal: actor, projectId, resourceId: pluginId, stopOnError: true },
      );
    }

    installed.delete(pluginId);
    await this.events?.emit('plugin:uninstalled', { projectId, pluginId }, { source: '@valdevra/projects' });
    return true;
  }

  public listInstalled(projectId: string): readonly string[] {
    return [...(this.projectInstalls.get(projectId)?.keys() ?? [])];
  }

  public getInstalledStates(projectId: string): readonly InstalledPluginState[] {
    return [...(this.projectInstalls.get(projectId)?.values() ?? [])];
  }

  public async execute<TInput = unknown, TOutput = unknown>(
    projectId: string,
    pluginId: string,
    input: TInput,
    actor: SecurityPrincipal,
  ): Promise<PluginRunResult<TOutput>> {
    this.authorization.authorizeOrThrow({
      principal: actor,
      scope: 'plugin',
      action: 'execute',
      projectId,
      resourceId: pluginId,
    });

    const installed = this.requireInstalled(projectId, pluginId);
    if (!installed.active) {
      throw new OperationalError(
        `Plugin "${pluginId}" is deactivated on project "${projectId}".`,
        { code: 'PLUGIN_DEACTIVATED' },
      );
    }

    const plugin = this.plugins.get(pluginId)!;
    // Construct an immutable, least-privilege SecurityPrincipal bound strictly to this single project.
    const pluginPrincipal: SecurityPrincipal = Object.freeze({
      id: `plugin:${plugin.id}`,
      kind: 'plugin' as const,
      roles: Object.freeze(['plugin-sandbox']),
      explicitPermissions: Object.freeze(plugin.permissions.filter((perm) => !perm.includes('*'))),
      projectScopes: Object.freeze([projectId]),
    });

    try {
      if (this.hooks) {
        await this.hooks.execute(
          STANDARD_HOOK_POINTS.PLUGIN.BEFORE_EXECUTE,
          { projectId, pluginId, input },
          { principal: actor, projectId, resourceId: pluginId, stopOnError: true },
        );
      }

      const executionContext = Object.freeze({
        projectId,
        pluginId,
        pluginPrincipal,
        config: installed.config,
      });
      const promise = Promise.resolve(plugin.execute(input, executionContext));
      const output = (
        plugin.timeoutMs !== undefined
          ? await withTimeout(promise, plugin.timeoutMs, `Plugin "${pluginId}"`)
          : await promise
      ) as TOutput;

      if (this.hooks) {
        await this.hooks.execute(
          STANDARD_HOOK_POINTS.PLUGIN.AFTER_EXECUTE,
          { projectId, pluginId, ok: true, output },
          { principal: actor, projectId, resourceId: pluginId },
        );
      }

      await this.events?.emit(
        'plugin:executed',
        { projectId, pluginId, ok: true },
        { source: '@valdevra/projects' },
      );
      return { ok: true, pluginId, projectId, output };
    } catch (error) {
      if (error instanceof AuthorizationError) {
        this.logger?.warn(`Plugin "${pluginId}" denied restricted action.`, {
          projectId,
          reason: error.message,
        });
      }
      const normalized = normalizeError(error, 'PLUGIN_EXECUTION_ERROR');
      this.logger?.error(`Isolated plugin "${pluginId}" threw an error.`, normalized, {
        projectId,
      });
      return {
        ok: false,
        pluginId,
        projectId,
        error: normalized.toJSON(),
      };
    }
  }

  private requireInstalled(projectId: string, pluginId: string): InstalledPluginState {
    const state = this.projectInstalls.get(projectId)?.get(pluginId);
    if (!state) {
      throw new OperationalError(
        `Plugin "${pluginId}" is not installed on project "${projectId}".`,
        { code: 'PLUGIN_NOT_INSTALLED' },
      );
    }
    return state;
  }
}
