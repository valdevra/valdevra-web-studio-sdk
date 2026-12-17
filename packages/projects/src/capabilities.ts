import { isForbiddenKey } from '@valdevra/utilities';
import { DependencyError, ValidationError } from '@valdevra/core';
import { STANDARD_HOOK_POINTS, type EventBus, type HookManager } from '@valdevra/events';
import type { SecurityPrincipal } from '@valdevra/security';
import type { ProjectManager, ProjectRecord } from './project-manager.ts';

export interface CapabilityConfigField {
  readonly type: 'string' | 'number' | 'boolean';
  readonly required?: boolean;
  readonly default?: unknown;
  readonly description?: string;
}

export interface CapabilityLifecycleContext {
  readonly projectId: string;
  readonly capabilityId: string;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface CapabilityDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category?: string;
  readonly description: string;
  readonly dependencies?: readonly string[];
  readonly conflicts?: readonly string[];
  readonly providesPermissions?: readonly string[];
  readonly configSchema?: Readonly<Record<string, CapabilityConfigField>>;
  readonly migrations?: readonly string[];
  readonly compatibleFrameworks?: readonly string[];
  onInstall?(ctx: CapabilityLifecycleContext): Promise<void> | void;
  onActivate?(ctx: CapabilityLifecycleContext): Promise<void> | void;
  onDeactivate?(ctx: CapabilityLifecycleContext): Promise<void> | void;
  onUninstall?(ctx: CapabilityLifecycleContext): Promise<void> | void;
}

export interface CapabilityStatusEntry {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly enabled: boolean;
  readonly config: Readonly<Record<string, unknown>>;
}

export class CapabilityRegistry {
  private readonly definitions = new Map<string, CapabilityDefinition>();
  private readonly projectConfigs = new Map<string, Map<string, Readonly<Record<string, unknown>>>>();
  private readonly events: EventBus | undefined;
  private readonly hooks: HookManager | undefined;

  constructor(options: { readonly events?: EventBus; readonly hooks?: HookManager } = {}) {
    this.events = options.events;
    this.hooks = options.hooks;
  }

  public register(capability: CapabilityDefinition): void {
    this.definitions.set(capability.id, capability);
  }

  public get(id: string): CapabilityDefinition | undefined {
    return this.definitions.get(id);
  }

  public list(): readonly CapabilityDefinition[] {
    return [...this.definitions.values()];
  }

  public configureForProject(
    projectId: string,
    capabilityId: string,
    config: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> {
    const def = this.definitions.get(capabilityId);
    if (!def) {
      throw new DependencyError(`Capability "${capabilityId}" is not registered.`, {
        code: 'CAPABILITY_NOT_FOUND',
      });
    }

    const resolved: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(def.configSchema ?? {})) {
      if (isForbiddenKey(key)) continue;
      const provided = Object.prototype.hasOwnProperty.call(config, key) ? config[key] : undefined;
      const val = provided !== undefined ? provided : field.default;
      if (field.required && val === undefined) {
        throw new ValidationError(
          `Capability "${capabilityId}" requires config field "${key}".`,
          { code: 'CAPABILITY_CONFIG_INVALID' },
        );
      }
      if (val !== undefined && typeof val !== field.type) {
        throw new ValidationError(
          `Capability "${capabilityId}" field "${key}" expected "${field.type}", received "${typeof val}".`,
          { code: 'CAPABILITY_CONFIG_INVALID' },
        );
      }
      if (val !== undefined) {
        resolved[key] = val;
      }
    }

    for (const [key, val] of Object.entries(config)) {
      if (isForbiddenKey(key)) continue;
      if (!Object.prototype.hasOwnProperty.call(resolved, key)) {
        resolved[key] = val;
      }
    }

    let map = this.projectConfigs.get(projectId);
    if (!map) {
      map = new Map();
      this.projectConfigs.set(projectId, map);
    }
    map.set(capabilityId, Object.freeze(resolved));
    return map.get(capabilityId)!;
  }

  public getStatusForProject(project: ProjectRecord): readonly CapabilityStatusEntry[] {
    const enabled = new Set(project.capabilities);
    const configs = this.projectConfigs.get(project.id);
    return [...this.definitions.values()].map((def) => ({
      id: def.id,
      name: def.name,
      version: def.version,
      enabled: enabled.has(def.id),
      config: configs?.get(def.id) ?? {},
    }));
  }

  public resolveActivationOrder(
    targetIds: readonly string[],
    alreadyEnabled: readonly string[] = [],
  ): readonly string[] {
    const combined = new Set<string>(alreadyEnabled);
    const ordered: string[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>(alreadyEnabled);

    const visit = (id: string): void => {
      if (visited.has(id)) return;
      if (visiting.has(id)) {
        throw new DependencyError(`Circular capability dependency detected at "${id}".`, {
          code: 'CIRCULAR_CAPABILITY_DEPENDENCY',
        });
      }
      const def = this.definitions.get(id);
      if (!def) {
        throw new DependencyError(`Capability "${id}" is not registered.`, {
          code: 'CAPABILITY_NOT_FOUND',
        });
      }

      visiting.add(id);
      for (const dep of def.dependencies ?? []) {
        visit(dep);
      }
      visiting.delete(id);

      for (const conflict of def.conflicts ?? []) {
        if (combined.has(conflict)) {
          throw new DependencyError(
            `Capability "${id}" conflicts with enabled capability "${conflict}".`,
            { code: 'CAPABILITY_CONFLICT', metadata: { capability: id, conflict } },
          );
        }
      }

      visited.add(id);
      combined.add(id);
      ordered.push(id);
    };

    for (const id of targetIds) {
      visit(id);
    }

    for (const id of combined) {
      const def = this.definitions.get(id);
      if (!def) continue;
      for (const conflict of def.conflicts ?? []) {
        if (combined.has(conflict)) {
          throw new DependencyError(
            `Capability "${id}" conflicts with "${conflict}".`,
            { code: 'CAPABILITY_CONFLICT', metadata: { capability: id, conflict } },
          );
        }
      }
    }

    return ordered;
  }

  public async enableForProject(
    projectManager: ProjectManager,
    projectId: string,
    capabilityIds: readonly string[],
    options: { readonly principal?: SecurityPrincipal; readonly configs?: Readonly<Record<string, Readonly<Record<string, unknown>>>> } = {},
  ): Promise<readonly string[]> {
    const authOpts = options.principal ? { principal: options.principal } : {};
    const project = projectManager.get(projectId, authOpts);
    if (!project) {
      throw new DependencyError(`Cannot enable capabilities for missing project "${projectId}".`, {
        code: 'PROJECT_NOT_FOUND',
      });
    }
    projectManager.assertAccess('update', projectId, authOpts);

    const toAdd = this.resolveActivationOrder(capabilityIds, project.capabilities);
    for (const id of toAdd) {
      const def = this.definitions.get(id)!;
      if (
        def.compatibleFrameworks &&
        def.compatibleFrameworks.length > 0 &&
        !def.compatibleFrameworks.includes(project.framework)
      ) {
        throw new DependencyError(
          `Capability "${id}" is incompatible with framework "${project.framework}".`,
          { code: 'CAPABILITY_FRAMEWORK_INCOMPATIBLE' },
        );
      }
    }

    for (const id of toAdd) {
      const def = this.definitions.get(id)!;
      const config = this.configureForProject(
        projectId,
        id,
        options.configs?.[id] ?? this.projectConfigs.get(projectId)?.get(id) ?? {},
      );
      const hookOpts = {
        ...(options.principal ? { principal: options.principal } : {}),
        projectId,
        resourceId: id,
        stopOnError: true,
      };
      if (this.hooks) {
        await this.hooks.execute(STANDARD_HOOK_POINTS.CAPABILITY.BEFORE_INSTALL, { projectId, capabilityId: id, config }, hookOpts);
      }
      await def.onInstall?.({ projectId, capabilityId: id, config });
      if (this.hooks) {
        await this.hooks.execute(STANDARD_HOOK_POINTS.CAPABILITY.AFTER_INSTALL, { projectId, capabilityId: id, config }, hookOpts);
        await this.hooks.execute(STANDARD_HOOK_POINTS.CAPABILITY.BEFORE_ACTIVATE, { projectId, capabilityId: id, config }, hookOpts);
      }
      await def.onActivate?.({ projectId, capabilityId: id, config });
      if (this.hooks) {
        await this.hooks.execute(STANDARD_HOOK_POINTS.CAPABILITY.AFTER_ACTIVATE, { projectId, capabilityId: id, config }, hookOpts);
      }
    }

    const nextList = [...project.capabilities, ...toAdd];
    await projectManager.setCapabilities(
      projectId,
      nextList,
      options.principal ? { principal: options.principal } : {},
    );
    await this.events?.emit(
      'capability:enabled',
      { projectId, enabled: toAdd },
      { source: '@valdevra/projects' },
    );
    return nextList;
  }

  public async disableForProject(
    projectManager: ProjectManager,
    projectId: string,
    capabilityId: string,
    options: { readonly principal?: SecurityPrincipal; readonly uninstall?: boolean } = {},
  ): Promise<readonly string[]> {
    const authOpts = options.principal ? { principal: options.principal } : {};
    const project = projectManager.get(projectId, authOpts);
    if (!project) {
      throw new DependencyError(`Project "${projectId}" not found.`, {
        code: 'PROJECT_NOT_FOUND',
      });
    }
    projectManager.assertAccess('update', projectId, authOpts);
    if (!project.capabilities.includes(capabilityId)) {
      return [...project.capabilities];
    }

    for (const existingId of project.capabilities) {
      if (existingId === capabilityId) continue;
      const def = this.definitions.get(existingId);
      if (def?.dependencies?.includes(capabilityId)) {
        throw new DependencyError(
          `Cannot disable "${capabilityId}" while dependent capability "${existingId}" is enabled.`,
          { code: 'CAPABILITY_IN_USE', metadata: { capabilityId, dependent: existingId } },
        );
      }
    }

    const def = this.definitions.get(capabilityId);
    const config = this.projectConfigs.get(projectId)?.get(capabilityId) ?? {};
    await def?.onDeactivate?.({ projectId, capabilityId, config });
    if (options.uninstall) {
      await def?.onUninstall?.({ projectId, capabilityId, config });
      this.projectConfigs.get(projectId)?.delete(capabilityId);
    }

    const nextList = project.capabilities.filter((id) => id !== capabilityId);
    await projectManager.setCapabilities(
      projectId,
      nextList,
      options.principal ? { principal: options.principal } : {},
    );
    await this.events?.emit(
      'capability:disabled',
      { projectId, capabilityId },
      { source: '@valdevra/projects' },
    );
    return nextList;
  }
}
