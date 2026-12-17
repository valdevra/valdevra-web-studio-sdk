import type { Logger } from '@valdevra/types';
import {
  createId,
  createTimestamp,
  deepClone,
  isForbiddenKey,
  isPlainObject,
  parseSemVer,
  safeJsonParse,
  safeJsonStringify,
} from '@valdevra/utilities';
import { OperationalError, ValidationError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import { STANDARD_HOOK_POINTS, type EventBus, type HookManager } from '@valdevra/events';
import { ProjectFilesystem, type StorageAdapter } from '@valdevra/infrastructure';

export type ProjectStatus = 'draft' | 'initialized' | 'active' | 'archived';

export interface ProjectTechnologyInfo {
  readonly framework: string;
  readonly frameworkVersion?: string;
  readonly language?: string;
  readonly languages?: readonly string[];
  readonly packageManager?: string;
  readonly runtime?: string;
  readonly buildSystem?: string;
  readonly projectType?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly description?: string;
  readonly framework: string;
  readonly projectType?: string;
  readonly languages?: readonly string[];
  readonly technology?: ProjectTechnologyInfo;
  readonly version: string;
  readonly rootPath: string;
  readonly status: ProjectStatus;
  readonly capabilities: readonly string[];
  readonly tags: readonly string[];
  readonly ownerId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateProjectInput {
  readonly id?: string;
  readonly name: string;
  readonly slug?: string;
  readonly description?: string;
  readonly framework?: string;
  readonly projectType?: string;
  readonly languages?: readonly string[];
  readonly technology?: Partial<ProjectTechnologyInfo>;
  readonly version?: string;
  readonly tags?: readonly string[];
  readonly ownerId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly initialFiles?: Readonly<Record<string, string>>;
}

export interface UpdateProjectInput {
  readonly name?: string;
  readonly description?: string;
  readonly framework?: string;
  readonly projectType?: string;
  readonly languages?: readonly string[];
  readonly technology?: Partial<ProjectTechnologyInfo>;
  readonly version?: string;
  readonly tags?: readonly string[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ProjectValidationReport {
  readonly projectId: string;
  readonly valid: boolean;
  readonly issues: readonly string[];
}

export interface ProjectExportBundle {
  readonly bundleVersion: '1.0.0';
  readonly exportedAt: string;
  readonly project: ProjectRecord;
  readonly files: Readonly<Record<string, string>>;
}

export interface ProjectActionOptions {
  readonly principal?: SecurityPrincipal;
}

export interface ProjectManagerOptions {
  readonly storage: StorageAdapter;
  readonly authorization?: AuthorizationEngine;
  readonly defaultPrincipal?: SecurityPrincipal;
  readonly events?: EventBus;
  readonly hooks?: HookManager;
  readonly logger?: Logger;
}

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function assertValidProjectId(id: string): void {
  if (!PROJECT_ID_PATTERN.test(id) || id.includes('..')) {
    throw new ValidationError(
      `Invalid project id "${id}". Expected 1-64 alphanumeric, dot, underscore, or hyphen characters without "..".`,
      { code: 'INVALID_PROJECT_ID', metadata: { projectId: id } },
    );
  }
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
}

export class ProjectManager {
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly filesystems = new Map<string, ProjectFilesystem>();
  private readonly storage: StorageAdapter;
  private readonly authorization: AuthorizationEngine | undefined;
  private readonly defaultPrincipal: SecurityPrincipal | undefined;
  private readonly events: EventBus | undefined;
  private readonly hooks: HookManager | undefined;
  private readonly logger: Logger | undefined;

  constructor(options: ProjectManagerOptions) {
    this.storage = options.storage;
    this.authorization = options.authorization;
    this.defaultPrincipal = options.defaultPrincipal;
    this.events = options.events;
    this.hooks = options.hooks;
    this.logger = options.logger;
  }

  public async create(
    input: CreateProjectInput,
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    if (!input.name.trim()) {
      throw new ValidationError('Project name must be non-empty.', {
        code: 'INVALID_PROJECT_NAME',
      });
    }
    const id = input.id !== undefined ? input.id.trim() : createId('prj');
    assertValidProjectId(id);
    if (this.projects.has(id)) {
      throw new ValidationError(`Project "${id}" already exists.`, {
        code: 'PROJECT_ALREADY_EXISTS',
      });
    }

    const version = input.version ?? '0.1.0';
    const parsedVer = parseSemVer(version);
    if (!parsedVer.ok) {
      throw new ValidationError(parsedVer.error, { code: 'INVALID_PROJECT_VERSION' });
    }

    this.authorize('create', id, options.principal);

    const effectivePrincipal = options.principal ?? this.defaultPrincipal;
    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.BEFORE_CREATE,
        { input: { ...input, id } },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId: id,
          stopOnError: true,
        },
      );
    }

    const framework = input.framework?.trim() || input.technology?.framework?.trim() || 'react-vite';
    const resolvedLanguages = input.technology?.languages ?? input.languages;
    const resolvedProjectType = input.technology?.projectType ?? input.projectType;
    const technology: ProjectTechnologyInfo = {
      framework,
      language: input.technology?.language ?? 'typescript',
      packageManager: input.technology?.packageManager ?? 'pnpm',
      runtime:
        input.technology?.runtime ??
        (framework === 'nodejs' || framework === 'node-esm'
          ? 'node'
          : framework === 'nextjs'
            ? 'hybrid'
            : 'browser'),
      ...(resolvedLanguages !== undefined ? { languages: [...resolvedLanguages] } : {}),
      ...(resolvedProjectType !== undefined ? { projectType: resolvedProjectType } : {}),
      ...(input.technology?.frameworkVersion !== undefined
        ? { frameworkVersion: input.technology.frameworkVersion }
        : {}),
      ...(input.technology?.buildSystem !== undefined
        ? { buildSystem: input.technology.buildSystem }
        : {}),
      ...(input.technology?.dependencies !== undefined
        ? { dependencies: { ...input.technology.dependencies } }
        : {}),
    };

    const now = createTimestamp();
    const record: ProjectRecord = {
      id,
      name: input.name.trim(),
      slug: input.slug?.trim() || slugify(input.name),
      ...(input.description !== undefined ? { description: input.description } : {}),
      framework,
      ...(input.projectType !== undefined ? { projectType: input.projectType } : {}),
      ...(input.languages !== undefined ? { languages: [...input.languages] } : {}),
      technology,
      version,
      rootPath: `projects/${id}`,
      status: 'draft',
      capabilities: [],
      tags: input.tags ? [...input.tags] : [],
      ...(input.ownerId !== undefined
        ? { ownerId: input.ownerId }
        : effectivePrincipal
          ? { ownerId: effectivePrincipal.id }
          : {}),
      ...(input.metadata !== undefined ? { metadata: deepClone(input.metadata) } : {}),
      createdAt: now,
      updatedAt: now,
    };

    const fs = this.createFilesystem(record);
    const fileOpts = this.fileAccessOptions(options.principal);
    const initialEntries = input.initialFiles ? Object.entries(input.initialFiles) : [];
    for (const [filePath, content] of initialEntries) {
      fs.resolvePath(filePath);
      if (typeof content !== 'string') {
        throw new ValidationError(`Initial file "${filePath}" must have string content.`, {
          code: 'INVALID_PROJECT_FILE',
          metadata: { projectId: id, path: filePath },
        });
      }
    }

    const writtenPaths: string[] = [];
    try {
      const manifestJson = safeJsonStringify(record, { space: 2 });
      if (manifestJson.ok) {
        await fs.writeText('valdevra.project.json', manifestJson.value, fileOpts);
        writtenPaths.push('valdevra.project.json');
      }

      for (const [filePath, content] of initialEntries) {
        await fs.writeText(filePath, content, fileOpts);
        writtenPaths.push(filePath);
      }
    } catch (error) {
      for (const written of writtenPaths) {
        const key = fs.resolvePath(written);
        await this.storage.delete(key).catch(() => undefined);
      }
      throw error;
    }

    this.projects.set(id, record);
    this.filesystems.set(id, fs);
    this.logger?.info(`Created project "${record.name}" (${id}).`, {
      framework: record.framework,
    });
    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.AFTER_CREATE,
        { project: deepClone(record) },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId: id,
        },
      );
    }
    await this.events?.emit('project:created', { project: record }, { source: '@valdevra/projects' });
    return deepClone(record);
  }

  public async initialize(
    projectId: string,
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    const project = this.requireProject(projectId);
    this.authorize('update', projectId, options.principal);

    if (this.hooks) {
      const effectivePrincipal = options.principal ?? this.defaultPrincipal;
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.INITIALIZE,
        { project },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId,
          stopOnError: true,
        },
      );
    }

    const updated: ProjectRecord = {
      ...project,
      status: 'active',
      updatedAt: createTimestamp(),
    };
    this.projects.set(projectId, updated);
    await this.syncManifest(updated, options.principal);
    await this.events?.emit('project:initialized', { project: updated }, { source: '@valdevra/projects' });
    return deepClone(updated);
  }

  public register(record: ProjectRecord, options: ProjectActionOptions = {}): ProjectRecord {
    assertValidProjectId(record.id);
    const expectedRoot = `projects/${record.id}`;
    if (record.rootPath !== expectedRoot) {
      throw new ValidationError(
        `Project rootPath must equal "${expectedRoot}", received "${record.rootPath}".`,
        { code: 'INVALID_PROJECT_ROOT', metadata: { projectId: record.id } },
      );
    }
    this.authorize('create', record.id, options.principal);
    if (this.projects.has(record.id)) {
      throw new ValidationError(`Project "${record.id}" is already registered.`, {
        code: 'PROJECT_ALREADY_EXISTS',
      });
    }
    const copy = deepClone(record);
    this.projects.set(record.id, copy);
    this.filesystems.set(record.id, this.createFilesystem(copy));
    return deepClone(copy);
  }

  public get(projectId: string, options: ProjectActionOptions = {}): ProjectRecord | undefined {
    const found = this.projects.get(projectId);
    if (!found) return undefined;
    this.authorize('read', projectId, options.principal);
    return deepClone(found);
  }

  public list(options: ProjectActionOptions = {}): readonly ProjectRecord[] {
    if (!this.authorization) {
      return [...this.projects.values()].map((p) => deepClone(p));
    }
    const principal = options.principal ?? this.defaultPrincipal;
    if (!principal) {
      throw new AuthorizationError(
        'Project "list" requires a SecurityPrincipal when AuthorizationEngine is active.',
      );
    }
    const visible: ProjectRecord[] = [];
    for (const project of this.projects.values()) {
      const decision = this.authorization.evaluate({
        principal,
        scope: 'project',
        action: 'read',
        projectId: project.id,
      });
      if (decision.allowed) {
        visible.push(deepClone(project));
      }
    }
    return visible;
  }

  public getFilesystem(projectId: string): ProjectFilesystem {
    this.requireProject(projectId);
    const fs = this.filesystems.get(projectId);
    if (!fs) {
      throw new OperationalError(`Missing isolated filesystem for project "${projectId}".`, {
        code: 'FILESYSTEM_NOT_FOUND',
      });
    }
    return fs;
  }

  public async update(
    projectId: string,
    patch: UpdateProjectInput,
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    const current = this.requireProject(projectId);
    this.authorize('update', projectId, options.principal);

    if (patch.name !== undefined && !patch.name.trim()) {
      throw new ValidationError('Project name cannot be empty.', { code: 'INVALID_PROJECT_NAME' });
    }
    if (patch.version !== undefined) {
      const parsed = parseSemVer(patch.version);
      if (!parsed.ok) {
        throw new ValidationError(parsed.error, { code: 'INVALID_PROJECT_VERSION' });
      }
    }

    const effectivePrincipal = options.principal ?? this.defaultPrincipal;
    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.BEFORE_UPDATE,
        { projectId, current: deepClone(current), patch },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId,
          stopOnError: true,
        },
      );
    }

    const nextFramework = patch.framework?.trim() ?? patch.technology?.framework?.trim() ?? current.framework;
    const nextProjectType = patch.projectType ?? patch.technology?.projectType;
    const nextLanguages = patch.languages ?? patch.technology?.languages;
    const mergedTechnology: ProjectTechnologyInfo | undefined =
      patch.technology || current.technology || patch.framework || nextProjectType || nextLanguages
        ? {
            ...(current.technology ?? {}),
            ...(patch.technology ?? {}),
            framework: nextFramework,
            ...(nextProjectType !== undefined ? { projectType: nextProjectType } : {}),
            ...(nextLanguages !== undefined ? { languages: [...nextLanguages] } : {}),
          }
        : undefined;

    const updated: ProjectRecord = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name.trim(), slug: slugify(patch.name) } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      framework: nextFramework,
      ...(patch.projectType !== undefined ? { projectType: patch.projectType } : {}),
      ...(patch.languages !== undefined ? { languages: [...patch.languages] } : {}),
      ...(mergedTechnology ? { technology: mergedTechnology } : {}),
      ...(patch.version !== undefined ? { version: patch.version } : {}),
      ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
      ...(patch.metadata !== undefined ? { metadata: deepClone(patch.metadata) } : {}),
      updatedAt: createTimestamp(),
    };
    this.projects.set(projectId, updated);
    await this.syncManifest(updated, options.principal);
    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.AFTER_UPDATE,
        { project: deepClone(updated) },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId,
        },
      );
    }
    await this.events?.emit('project:updated', { project: updated }, { source: '@valdevra/projects' });
    return deepClone(updated);
  }

  public async setCapabilities(
    projectId: string,
    capabilities: readonly string[],
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    const current = this.requireProject(projectId);
    this.authorize('update', projectId, options.principal);
    const updated: ProjectRecord = {
      ...current,
      capabilities: [...new Set(capabilities)],
      updatedAt: createTimestamp(),
    };
    this.projects.set(projectId, updated);
    await this.syncManifest(updated, options.principal);
    return deepClone(updated);
  }

  public assertAccess(
    action: 'create' | 'read' | 'update' | 'delete',
    projectId: string,
    options: ProjectActionOptions = {},
  ): void {
    this.authorize(action, projectId, options.principal);
  }

  public async validate(
    projectId: string,
    options: ProjectActionOptions = {},
  ): Promise<ProjectValidationReport> {
    const project = this.requireProject(projectId);
    this.authorize('read', projectId, options.principal);
    const issues: string[] = [];
    if (!project.name.trim()) issues.push('Project name is missing.');
    if (!parseSemVer(project.version).ok) issues.push(`Invalid SemVer "${project.version}".`);
    if (!project.framework.trim()) issues.push('Target framework is missing.');
    const fs = this.getFilesystem(projectId);
    const hasManifest = await fs.exists(
      'valdevra.project.json',
      this.fileAccessOptions(options.principal),
    );
    if (!hasManifest) issues.push('Missing valdevra.project.json in project workspace.');
    return {
      projectId,
      valid: issues.length === 0,
      issues,
    };
  }

  public async clone(
    sourceProjectId: string,
    newName: string,
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    const source = this.requireProject(sourceProjectId);
    this.authorize('read', sourceProjectId, options.principal);
    const sourceFs = this.getFilesystem(sourceProjectId);
    const files = await sourceFs.snapshotFiles(this.fileAccessOptions(options.principal));
    const clonedFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      if (k !== 'valdevra.project.json') {
        clonedFiles[k] = v;
      }
    }
    const created = await this.create(
      {
        name: newName,
        ...(source.description !== undefined ? { description: source.description } : {}),
        framework: source.framework,
        ...(source.projectType !== undefined ? { projectType: source.projectType } : {}),
        ...(source.languages !== undefined ? { languages: [...source.languages] } : {}),
        ...(source.technology !== undefined ? { technology: source.technology } : {}),
        version: source.version,
        tags: source.tags,
        ...(source.metadata !== undefined ? { metadata: source.metadata } : {}),
        initialFiles: clonedFiles,
      },
      options,
    );
    return this.setCapabilities(created.id, source.capabilities, options);
  }

  public async exportProject(
    projectId: string,
    options: ProjectActionOptions = {},
  ): Promise<ProjectExportBundle> {
    const project = this.requireProject(projectId);
    this.authorize('read', projectId, options.principal);
    const fs = this.getFilesystem(projectId);
    const files = await fs.snapshotFiles(this.fileAccessOptions(options.principal));
    return {
      bundleVersion: '1.0.0',
      exportedAt: createTimestamp(),
      project: deepClone(project),
      files,
    };
  }

  public async importProject(
    bundle: ProjectExportBundle | string,
    options: ProjectActionOptions & { readonly overrideId?: string } = {},
  ): Promise<ProjectRecord> {
    let parsed: ProjectExportBundle;
    if (typeof bundle === 'string') {
      const json = safeJsonParse<ProjectExportBundle>(bundle);
      if (!json.ok) {
        throw new ValidationError(`Invalid project bundle JSON: ${json.error}`, {
          code: 'INVALID_IMPORT_BUNDLE',
        });
      }
      parsed = json.value;
    } else {
      parsed = bundle;
    }

    if (
      !isPlainObject(parsed) ||
      parsed.bundleVersion !== '1.0.0' ||
      !isPlainObject(parsed.project) ||
      typeof parsed.project.name !== 'string' ||
      !parsed.project.name.trim()
    ) {
      throw new ValidationError('Unsupported or malformed project export bundle.', {
        code: 'INVALID_IMPORT_BUNDLE',
      });
    }

    if (parsed.files !== undefined && !isPlainObject(parsed.files)) {
      throw new ValidationError('Project export bundle files must be a plain object.', {
        code: 'INVALID_IMPORT_BUNDLE',
      });
    }

    const importFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.files ?? {})) {
      if (k === 'valdevra.project.json' || isForbiddenKey(k)) continue;
      if (typeof v !== 'string') {
        throw new ValidationError(`Imported file "${k}" must contain string content.`, {
          code: 'INVALID_IMPORT_BUNDLE',
        });
      }
      Object.defineProperty(importFiles, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    const created = await this.create(
      {
        ...(options.overrideId ? { id: options.overrideId } : {}),
        name: parsed.project.name,
        ...(parsed.project.description !== undefined
          ? { description: parsed.project.description }
          : {}),
        framework: parsed.project.framework,
        ...(parsed.project.projectType !== undefined
          ? { projectType: parsed.project.projectType }
          : {}),
        ...(parsed.project.languages !== undefined
          ? { languages: [...parsed.project.languages] }
          : {}),
        ...(parsed.project.technology !== undefined
          ? { technology: parsed.project.technology }
          : {}),
        version: parsed.project.version,
        tags: parsed.project.tags,
        ...(parsed.project.metadata !== undefined
          ? { metadata: parsed.project.metadata }
          : {}),
        initialFiles: importFiles,
      },
      options,
    );
    return this.setCapabilities(created.id, parsed.project.capabilities ?? [], options);
  }

  public async archive(
    projectId: string,
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    const project = this.requireProject(projectId);
    this.authorize('update', projectId, options.principal);
    const archived: ProjectRecord = {
      ...project,
      status: 'archived',
      updatedAt: createTimestamp(),
    };
    this.projects.set(projectId, archived);
    await this.syncManifest(archived, options.principal);
    await this.events?.emit('project:archived', { project: archived }, { source: '@valdevra/projects' });
    return deepClone(archived);
  }

  public async restore(
    projectId: string,
    options: ProjectActionOptions = {},
  ): Promise<ProjectRecord> {
    const project = this.requireProject(projectId);
    this.authorize('update', projectId, options.principal);
    if (project.status !== 'archived') {
      throw new OperationalError(
        `Project "${projectId}" cannot be restored because its status is "${project.status}".`,
        { code: 'PROJECT_NOT_ARCHIVED', metadata: { projectId, status: project.status } },
      );
    }
    const restored: ProjectRecord = {
      ...project,
      status: 'active',
      updatedAt: createTimestamp(),
    };
    this.projects.set(projectId, restored);
    await this.syncManifest(restored, options.principal);
    await this.events?.emit('project:restored', { project: restored }, { source: '@valdevra/projects' });
    return deepClone(restored);
  }

  public async delete(
    projectId: string,
    options: ProjectActionOptions = {},
  ): Promise<boolean> {
    const project = this.projects.get(projectId);
    if (!project) return false;
    this.authorize('delete', projectId, options.principal);

    const effectivePrincipal = options.principal ?? this.defaultPrincipal;
    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.BEFORE_DELETE,
        { project: deepClone(project) },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId,
          stopOnError: true,
        },
      );
    }

    const fs = this.filesystems.get(projectId);
    if (fs) {
      const fileOpts = this.fileAccessOptions(options.principal);
      const files = await fs.listFiles('', fileOpts);
      for (const file of files) {
        await fs.deleteFile(file, fileOpts);
      }
      const rootPrefix = `${project.rootPath.replace(/\/+$/, '')}/`;
      const remaining = await this.storage.list(rootPrefix);
      for (const entry of remaining) {
        if (entry.key.endsWith('/.keep') || entry.key === `${rootPrefix}.keep`) {
          await this.storage.delete(entry.key);
        }
      }
    }

    this.filesystems.delete(projectId);
    this.projects.delete(projectId);
    if (this.hooks) {
      await this.hooks.execute(
        STANDARD_HOOK_POINTS.PROJECT.AFTER_DELETE,
        { projectId },
        {
          ...(effectivePrincipal ? { principal: effectivePrincipal } : {}),
          projectId,
        },
      );
    }
    await this.events?.emit('project:deleted', { projectId }, { source: '@valdevra/projects' });
    return true;
  }

  private fileAccessOptions(principal?: SecurityPrincipal): { readonly principal?: SecurityPrincipal } {
    const effective = principal ?? this.defaultPrincipal;
    return effective ? { principal: effective } : {};
  }

  private requireProject(projectId: string): ProjectRecord {
    const project = this.projects.get(projectId);
    if (!project) {
      throw new OperationalError(`Project "${projectId}" does not exist.`, {
        code: 'PROJECT_NOT_FOUND',
        metadata: { projectId },
      });
    }
    return project;
  }

  private createFilesystem(record: ProjectRecord): ProjectFilesystem {
    return new ProjectFilesystem({
      projectId: record.id,
      rootPath: record.rootPath,
      storage: this.storage,
      ...(this.authorization ? { authorization: this.authorization } : {}),
      ...(this.defaultPrincipal ? { defaultPrincipal: this.defaultPrincipal } : {}),
    });
  }

  private async syncManifest(record: ProjectRecord, principal?: SecurityPrincipal): Promise<void> {
    const fs = this.filesystems.get(record.id);
    if (!fs) return;
    const json = safeJsonStringify(record, { space: 2 });
    if (json.ok) {
      await fs.writeText('valdevra.project.json', json.value, this.fileAccessOptions(principal));
    }
  }

  private authorize(
    action: 'create' | 'read' | 'update' | 'delete',
    projectId: string,
    overridePrincipal?: SecurityPrincipal,
  ): void {
    if (!this.authorization) return;
    const principal = overridePrincipal ?? this.defaultPrincipal;
    if (!principal) {
      throw new AuthorizationError(
        `Project "${action}" requires a SecurityPrincipal when AuthorizationEngine is active.`,
        { projectId },
      );
    }
    this.authorization.authorizeOrThrow({
      principal,
      scope: 'project',
      action,
      projectId,
    });
  }
}
