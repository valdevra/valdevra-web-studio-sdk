import { ValidationError, OperationalError } from '@valdevra/core';
import type { ProjectFilesystem } from '@valdevra/infrastructure';
import type { SecurityPrincipal } from '@valdevra/security';
import {
  isForbiddenKey,
  resolveSafeRelativePath,
  type CancellationToken,
} from '@valdevra/utilities';

export interface TemplateParameter {
  readonly name: string;
  readonly type: 'string' | 'boolean' | 'number';
  readonly required?: boolean;
  readonly defaultValue?: string | boolean | number;
}

export interface TemplateFileSpec {
  readonly path: string;
  readonly content: string;
  readonly conditionKey?: string;
}

export interface TemplatePostAction {
  readonly id: string;
  readonly kind: 'install-dependencies' | 'format' | 'typecheck' | 'info' | 'command';
  readonly description: string;
  readonly command?: string;
}

export interface TemplateDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly parameters?: readonly TemplateParameter[];
  readonly directories?: readonly string[];
  readonly files: readonly TemplateFileSpec[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly postActions?: readonly TemplatePostAction[];
}

export interface TemplateValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export type ConflictStrategy = 'fail' | 'skip' | 'overwrite';

export interface PlannedFileOutput {
  readonly path: string;
  readonly content: string;
  readonly conflict: boolean;
  readonly action: 'create' | 'overwrite' | 'skip';
}

export interface GenerationPlan {
  readonly templateId: string;
  readonly dryRun: boolean;
  readonly directories: readonly string[];
  readonly files: readonly PlannedFileOutput[];
  readonly conflicts: readonly string[];
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly postActions: readonly TemplatePostAction[];
}

export interface GenerationReport extends GenerationPlan {
  readonly createdDirectories: readonly string[];
  readonly writtenPaths: readonly string[];
  readonly skippedPaths: readonly string[];
}

function isSafeTemplatePath(raw: string): boolean {
  if (!raw || raw.includes('\\') || raw.includes('\0')) {
    return false;
  }
  const substituted = raw.replace(/\{\{[^}]+\}\}/g, 'x');
  const resolved = resolveSafeRelativePath('template-root', substituted);
  return resolved.ok && resolved.value !== 'template-root';
}

export function renderTemplateString(
  template: string,
  params: Readonly<Record<string, unknown>>,
): string {
  const readParam = (key: string): unknown =>
    !isForbiddenKey(key) && Object.prototype.hasOwnProperty.call(params, key)
      ? params[key]
      : undefined;

  // Handle simple conditional blocks without eval: {{#if key}}...{{else}}...{{/if}} and {{#unless key}}...{{/unless}}.
  const withIf = template.replace(
    /\{\{#if\s+([a-zA-Z0-9_.-]+)\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_match, key: string, body: string) => {
      const elseIndex = body.indexOf('{{else}}');
      if (elseIndex === -1) {
        return readParam(key) ? body : '';
      }
      const truthyBody = body.slice(0, elseIndex);
      const falsyBody = body.slice(elseIndex + '{{else}}'.length);
      return readParam(key) ? truthyBody : falsyBody;
    },
  );
  const withConditionals = withIf.replace(
    /\{\{#unless\s+([a-zA-Z0-9_.-]+)\}\}([\s\S]*?)\{\{\/unless\}\}/g,
    (_match, key: string, body: string) => (readParam(key) ? '' : body),
  );
  return withConditionals.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, key: string) => {
    const val = readParam(key);
    return val === undefined || val === null ? '' : String(val);
  });
}

export class GeneratorEngine {
  private readonly templates = new Map<string, TemplateDefinition>();

  public registerTemplate(template: TemplateDefinition): void {
    this.templates.set(template.id, template);
  }

  public getTemplate(id: string): TemplateDefinition | undefined {
    return this.templates.get(id);
  }

  public listTemplates(): readonly TemplateDefinition[] {
    return [...this.templates.values()];
  }

  public validateTemplate(template: TemplateDefinition): TemplateValidationResult {
    const errors: string[] = [];
    if (!template.id.trim()) errors.push('Template id must be non-empty.');
    if (!template.name.trim()) errors.push('Template name must be non-empty.');
    if (!template.version.trim()) errors.push('Template version must be non-empty.');

    const seenParams = new Set<string>();
    for (const param of template.parameters ?? []) {
      if (!param.name.trim()) {
        errors.push('Template parameter name must be non-empty.');
        continue;
      }
      if (seenParams.has(param.name)) {
        errors.push(`Duplicate parameter "${param.name}".`);
      }
      seenParams.add(param.name);
      if (param.defaultValue !== undefined && typeof param.defaultValue !== param.type) {
        errors.push(
          `Parameter "${param.name}" defaultValue expected "${param.type}", received "${typeof param.defaultValue}".`,
        );
      }
    }

    const seenDirs = new Set<string>();
    for (const dir of template.directories ?? []) {
      if (!isSafeTemplatePath(dir)) {
        errors.push(`Directory "${dir}" must be a safe relative path.`);
      }
      if (seenDirs.has(dir)) {
        errors.push(`Duplicate directory entry "${dir}".`);
      }
      seenDirs.add(dir);
    }

    const seenFiles = new Set<string>();
    for (const file of template.files) {
      if (!file.path.trim()) {
        errors.push('Template file path must be non-empty.');
        continue;
      }
      if (!isSafeTemplatePath(file.path)) {
        errors.push(`Template file path "${file.path}" must be a safe relative path.`);
      }
      if (!file.conditionKey && seenFiles.has(file.path)) {
        errors.push(`Duplicate unconditional file path "${file.path}".`);
      }
      if (!file.conditionKey) {
        seenFiles.add(file.path);
      }
    }

    return { valid: errors.length === 0, errors };
  }

  public resolveParameters(
    template: TemplateDefinition,
    rawParams: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> {
    const resolved: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rawParams)) {
      if (!isForbiddenKey(key)) {
        resolved[key] = value;
      }
    }
    for (const param of template.parameters ?? []) {
      if (isForbiddenKey(param.name)) {
        continue;
      }
      const value = Object.prototype.hasOwnProperty.call(resolved, param.name)
        ? resolved[param.name]
        : undefined;
      if (value === undefined) {
        if (param.defaultValue !== undefined) {
          resolved[param.name] = param.defaultValue;
        } else if (param.required) {
          throw new ValidationError(
            `Missing required parameter "${param.name}" for template "${template.id}".`,
            { code: 'TEMPLATE_PARAM_REQUIRED', metadata: { templateId: template.id, param: param.name } },
          );
        }
      } else if (typeof value !== param.type) {
        throw new ValidationError(
          `Parameter "${param.name}" expected "${param.type}", received "${typeof value}".`,
          { code: 'TEMPLATE_PARAM_TYPE_MISMATCH' },
        );
      }
    }
    return resolved;
  }

  public async plan(
    templateId: string,
    rawParams: Readonly<Record<string, unknown>>,
    filesystem: ProjectFilesystem,
    options: {
      readonly conflictStrategy?: ConflictStrategy;
      readonly dryRun?: boolean;
      readonly principal?: SecurityPrincipal;
      readonly token?: CancellationToken;
    } = {},
  ): Promise<GenerationPlan> {
    options.token?.throwIfCancelled();
    const template = this.templates.get(templateId);
    if (!template) {
      throw new OperationalError(`Template "${templateId}" is not registered.`, {
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    const params = this.resolveParameters(template, rawParams);
    const conflictStrategy = options.conflictStrategy ?? 'fail';
    const directories: string[] = [];
    const seenDirs = new Set<string>();
    for (const rawDir of template.directories ?? []) {
      options.token?.throwIfCancelled();
      const rawRendered = renderTemplateString(rawDir, params).trim();
      if (!rawRendered) continue;
      if (rawRendered.startsWith('/') || rawRendered.startsWith('\\')) {
        filesystem.resolvePath(rawRendered);
      }
      const renderedDir = rawRendered.replace(/\/+$/, '');
      if (!renderedDir || seenDirs.has(renderedDir)) continue;
      filesystem.resolvePath(renderedDir);
      seenDirs.add(renderedDir);
      directories.push(renderedDir);
    }

    const planned: PlannedFileOutput[] = [];
    const conflicts: string[] = [];

    for (const fileSpec of template.files) {
      options.token?.throwIfCancelled();
      if (
        fileSpec.conditionKey &&
        (isForbiddenKey(fileSpec.conditionKey) ||
          !Object.prototype.hasOwnProperty.call(params, fileSpec.conditionKey) ||
          !params[fileSpec.conditionKey])
      ) {
        continue;
      }
      const renderedPath = renderTemplateString(fileSpec.path, params);
      // Validate path containment early via filesystem.resolvePath.
      filesystem.resolvePath(renderedPath);

      const exists = await filesystem.exists(
        renderedPath,
        options.principal ? { principal: options.principal } : {},
      );
      if (exists) {
        conflicts.push(renderedPath);
      }

      const action: PlannedFileOutput['action'] = !exists
        ? 'create'
        : conflictStrategy === 'overwrite'
          ? 'overwrite'
          : 'skip';

      planned.push({
        path: renderedPath,
        content: renderTemplateString(fileSpec.content, params),
        conflict: exists,
        action,
      });
    }

    if (conflicts.length > 0 && conflictStrategy === 'fail' && !options.dryRun) {
      throw new ValidationError(
        `Template "${templateId}" conflicted with existing files: ${conflicts.join(', ')}`,
        { code: 'GENERATOR_FILE_CONFLICT', metadata: { conflicts } },
      );
    }

    return {
      templateId,
      dryRun: Boolean(options.dryRun),
      directories,
      files: planned,
      conflicts,
      dependencies: template.dependencies ? { ...template.dependencies } : {},
      devDependencies: template.devDependencies ? { ...template.devDependencies } : {},
      postActions: template.postActions ? [...template.postActions] : [],
    };
  }

  public async generate(
    templateId: string,
    rawParams: Readonly<Record<string, unknown>>,
    filesystem: ProjectFilesystem,
    options: {
      readonly conflictStrategy?: ConflictStrategy;
      readonly dryRun?: boolean;
      readonly principal?: SecurityPrincipal;
      readonly token?: CancellationToken;
    } = {},
  ): Promise<GenerationReport> {
    const plan = await this.plan(templateId, rawParams, filesystem, options);
    const createdDirectories: string[] = [];
    const writtenPaths: string[] = [];
    const skippedPaths: string[] = [];

    if (!options.dryRun) {
      for (const dir of plan.directories) {
        options.token?.throwIfCancelled();
        await filesystem.createDirectory(
          dir,
          options.principal ? { principal: options.principal } : {},
        );
        createdDirectories.push(dir);
      }

      for (const file of plan.files) {
        options.token?.throwIfCancelled();
        if (file.action === 'skip') {
          skippedPaths.push(file.path);
          continue;
        }
        await filesystem.writeText(file.path, file.content, {
          ...(options.principal ? { principal: options.principal } : {}),
          overwrite: file.action === 'overwrite',
        });
        writtenPaths.push(file.path);
      }
    }

    return {
      ...plan,
      createdDirectories,
      writtenPaths,
      skippedPaths,
    };
  }
}
