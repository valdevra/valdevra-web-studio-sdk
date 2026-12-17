import { createTimestamp } from '@valdevra/utilities';
import { DependencyError, OperationalError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import type { EventBus } from '@valdevra/events';

export interface ModuleContext {
  readonly projectId: string;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface ModuleDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly dependencies?: readonly string[];
  readonly requiredCapabilities?: readonly string[];
  readonly permissions?: readonly string[];
  readonly serviceKeys?: readonly string[];
  readonly eventSubscriptions?: readonly string[];
  onInstall?(ctx: ModuleContext): void | Promise<void>;
  onActivate?(ctx: ModuleContext): void | Promise<void>;
  onDeactivate?(ctx: ModuleContext): void | Promise<void>;
  onUninstall?(ctx: ModuleContext): void | Promise<void>;
}

export interface InstalledModuleState {
  readonly moduleId: string;
  readonly projectId: string;
  readonly version: string;
  readonly active: boolean;
  readonly config: Readonly<Record<string, unknown>>;
  readonly installedAt: string;
}

export class ModuleRegistry {
  private readonly definitions = new Map<string, ModuleDefinition>();
  private readonly projectModules = new Map<string, Map<string, InstalledModuleState>>();
  private readonly authorization: AuthorizationEngine | undefined;
  private readonly events: EventBus | undefined;

  constructor(
    options: {
      readonly authorization?: AuthorizationEngine;
      readonly events?: EventBus;
    } = {},
  ) {
    this.authorization = options.authorization;
    this.events = options.events;
  }

  public register(definition: ModuleDefinition): void {
    this.definitions.set(definition.id, definition);
  }

  public listRegistered(): readonly ModuleDefinition[] {
    return [...this.definitions.values()];
  }

  public listForProject(projectId: string): readonly InstalledModuleState[] {
    const map = this.projectModules.get(projectId);
    return map ? [...map.values()] : [];
  }

  public async install(
    projectId: string,
    moduleId: string,
    options: {
      readonly principal?: SecurityPrincipal;
      readonly projectCapabilities?: readonly string[];
      readonly config?: Readonly<Record<string, unknown>>;
    } = {},
  ): Promise<InstalledModuleState> {
    this.authorize('install', projectId, moduleId, options.principal);
    const def = this.definitions.get(moduleId);
    if (!def) {
      throw new DependencyError(`Module "${moduleId}" is not registered.`, {
        code: 'MODULE_NOT_FOUND',
      });
    }

    const enabledCaps = new Set(options.projectCapabilities ?? []);
    for (const reqCap of def.requiredCapabilities ?? []) {
      if (!enabledCaps.has(reqCap)) {
        throw new DependencyError(
          `Module "${moduleId}" requires capability "${reqCap}" to be enabled on project "${projectId}".`,
          { code: 'MISSING_REQUIRED_CAPABILITY', metadata: { moduleId, requiredCapability: reqCap } },
        );
      }
    }

    let projMap = this.projectModules.get(projectId);
    if (!projMap) {
      projMap = new Map();
      this.projectModules.set(projectId, projMap);
    }

    for (const dep of def.dependencies ?? []) {
      if (!projMap.has(dep)) {
        throw new DependencyError(
          `Module "${moduleId}" requires dependent module "${dep}" to be installed on "${projectId}".`,
          { code: 'MISSING_MODULE_DEPENDENCY', metadata: { moduleId, dependency: dep } },
        );
      }
    }

    const config = Object.freeze({ ...(options.config ?? {}) });
    await def.onInstall?.({ projectId, config });

    const state: InstalledModuleState = {
      moduleId,
      projectId,
      version: def.version,
      active: false,
      config,
      installedAt: createTimestamp(),
    };
    projMap.set(moduleId, state);
    await this.events?.emit('module:installed', state, { source: '@valdevra/projects' });
    return state;
  }

  public async activate(
    projectId: string,
    moduleId: string,
    options: { readonly principal?: SecurityPrincipal } = {},
  ): Promise<InstalledModuleState> {
    this.authorize('activate', projectId, moduleId, options.principal);
    const state = this.requireInstalled(projectId, moduleId);
    const def = this.definitions.get(moduleId)!;
    if (!state.active) {
      await def.onActivate?.({ projectId, config: state.config });
    }
    const next: InstalledModuleState = { ...state, active: true };
    this.projectModules.get(projectId)!.set(moduleId, next);
    await this.events?.emit('module:activated', next, { source: '@valdevra/projects' });
    return next;
  }

  public async deactivate(
    projectId: string,
    moduleId: string,
    options: { readonly principal?: SecurityPrincipal } = {},
  ): Promise<InstalledModuleState> {
    this.authorize('activate', projectId, moduleId, options.principal);
    const state = this.requireInstalled(projectId, moduleId);
    const def = this.definitions.get(moduleId)!;
    if (state.active) {
      await def.onDeactivate?.({ projectId, config: state.config });
    }
    const next: InstalledModuleState = { ...state, active: false };
    this.projectModules.get(projectId)!.set(moduleId, next);
    await this.events?.emit('module:deactivated', next, { source: '@valdevra/projects' });
    return next;
  }

  public async uninstall(
    projectId: string,
    moduleId: string,
    options: { readonly principal?: SecurityPrincipal } = {},
  ): Promise<boolean> {
    this.authorize('install', projectId, moduleId, options.principal);
    const projMap = this.projectModules.get(projectId);
    const state = projMap?.get(moduleId);
    if (!projMap || !state) return false;

    for (const [otherId] of projMap.entries()) {
      if (otherId === moduleId) continue;
      const otherDef = this.definitions.get(otherId);
      if (otherDef?.dependencies?.includes(moduleId)) {
        throw new DependencyError(
          `Cannot uninstall module "${moduleId}" while dependent module "${otherId}" is installed.`,
          { code: 'MODULE_IN_USE', metadata: { moduleId, dependent: otherId } },
        );
      }
    }

    const def = this.definitions.get(moduleId);
    if (state.active) {
      await def?.onDeactivate?.({ projectId, config: state.config });
    }
    await def?.onUninstall?.({ projectId, config: state.config });
    projMap.delete(moduleId);
    await this.events?.emit('module:uninstalled', { projectId, moduleId }, { source: '@valdevra/projects' });
    return true;
  }

  private requireInstalled(projectId: string, moduleId: string): InstalledModuleState {
    const state = this.projectModules.get(projectId)?.get(moduleId);
    if (!state) {
      throw new OperationalError(
        `Module "${moduleId}" is not installed on project "${projectId}".`,
        { code: 'MODULE_NOT_INSTALLED' },
      );
    }
    return state;
  }

  private authorize(
    action: 'install' | 'activate',
    projectId: string,
    moduleId: string,
    principal?: SecurityPrincipal,
  ): void {
    if (!this.authorization) return;
    if (!principal) {
      throw new AuthorizationError(
        `Module "${action}" requires a SecurityPrincipal when AuthorizationEngine is active.`,
        { projectId, moduleId },
      );
    }
    this.authorization.authorizeOrThrow({
      principal,
      scope: 'module',
      action,
      projectId,
      resourceId: moduleId,
    });
  }
}
