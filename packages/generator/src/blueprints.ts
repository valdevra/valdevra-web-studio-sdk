import { DependencyError, OperationalError } from '@valdevra/core';
import type { CapabilityRegistry, ProjectManager } from '@valdevra/projects';
import type { SecurityPrincipal } from '@valdevra/security';
import { isForbiddenKey, type CancellationToken } from '@valdevra/utilities';
import {
  GeneratorEngine,
  type ConflictStrategy,
  type GenerationReport,
  type TemplateDefinition,
  type TemplatePostAction,
} from './generator.ts';

export type BlueprintCategory =
  | 'business-website'
  | 'cms'
  | 'blog'
  | 'ecommerce'
  | 'saas'
  | 'crm'
  | 'erp'
  | 'dashboard'
  | 'api'
  | 'custom';

export interface BlueprintDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly category?: BlueprintCategory;
  readonly framework: string;
  readonly extends?: string;
  readonly capabilities: readonly string[];
  readonly modules?: readonly string[];
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly frameworkRequirements?: Readonly<Record<string, string>>;
  readonly languageRequirements?: Readonly<Record<string, string>>;
  readonly templates: readonly TemplateDefinition[];
  readonly defaultParams?: Readonly<Record<string, unknown>>;
}

export interface BlueprintValidationResult {
  readonly valid: boolean;
  readonly blueprintId: string;
  readonly errors: readonly string[];
}

export interface BlueprintApplyReport {
  readonly blueprintId: string;
  readonly projectId: string;
  readonly enabledCapabilities: readonly string[];
  readonly modules: readonly string[];
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly postActions: readonly TemplatePostAction[];
  readonly templateReports: readonly GenerationReport[];
}

function copySafeStringEntries(
  target: Record<string, string>,
  source: Readonly<Record<string, string>> | undefined,
): void {
  if (!source) return;
  for (const [key, value] of Object.entries(source)) {
    if (!isForbiddenKey(key)) {
      target[key] = value;
    }
  }
}

export class BlueprintEngine {
  private readonly blueprints = new Map<string, BlueprintDefinition>();

  constructor(builtins: readonly BlueprintDefinition[] = createBuiltinBlueprints()) {
    for (const bp of builtins) {
      this.register(bp);
    }
  }

  public register(blueprint: BlueprintDefinition): void {
    this.blueprints.set(blueprint.id, blueprint);
  }

  public get(id: string): BlueprintDefinition | undefined {
    return this.blueprints.get(id);
  }

  public list(): readonly BlueprintDefinition[] {
    return [...this.blueprints.values()];
  }

  public compose(id: string, visited = new Set<string>()): BlueprintDefinition {
    if (visited.has(id)) {
      throw new DependencyError(`Circular blueprint inheritance at "${id}".`, {
        code: 'CIRCULAR_BLUEPRINT',
      });
    }
    const bp = this.blueprints.get(id);
    if (!bp) {
      throw new OperationalError(`Blueprint "${id}" is not registered.`, {
        code: 'BLUEPRINT_NOT_FOUND',
      });
    }
    if (!bp.extends) {
      return bp;
    }

    visited.add(id);
    const parent = this.compose(bp.extends, visited);
    const mergedModules = [...new Set([...(parent.modules ?? []), ...(bp.modules ?? [])])];
    const mergedDeps: Record<string, string> = {};
    copySafeStringEntries(mergedDeps, parent.dependencies);
    copySafeStringEntries(mergedDeps, bp.dependencies);
    const mergedDevDeps: Record<string, string> = {};
    copySafeStringEntries(mergedDevDeps, parent.devDependencies);
    copySafeStringEntries(mergedDevDeps, bp.devDependencies);
    const mergedReqs = {
      ...(parent.frameworkRequirements ?? {}),
      ...(bp.frameworkRequirements ?? {}),
    };
    const mergedLangReqs = {
      ...(parent.languageRequirements ?? {}),
      ...(bp.languageRequirements ?? {}),
    };
    return {
      ...parent,
      ...bp,
      capabilities: [...new Set([...parent.capabilities, ...bp.capabilities])],
      ...(mergedModules.length > 0 ? { modules: mergedModules } : {}),
      ...(Object.keys(mergedDeps).length > 0 ? { dependencies: mergedDeps } : {}),
      ...(Object.keys(mergedDevDeps).length > 0 ? { devDependencies: mergedDevDeps } : {}),
      ...(Object.keys(mergedReqs).length > 0 ? { frameworkRequirements: mergedReqs } : {}),
      ...(Object.keys(mergedLangReqs).length > 0 ? { languageRequirements: mergedLangReqs } : {}),
      templates: [...parent.templates, ...bp.templates],
      defaultParams: { ...parent.defaultParams, ...bp.defaultParams },
    };
  }

  public validate(blueprintId: string): BlueprintValidationResult {
    const errors: string[] = [];
    let composed: BlueprintDefinition;
    try {
      composed = this.compose(blueprintId);
    } catch (error) {
      return {
        valid: false,
        blueprintId,
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }

    if (!composed.name.trim()) errors.push('Blueprint name must be non-empty.');
    if (!composed.version.trim()) errors.push('Blueprint version must be non-empty.');
    if (!composed.framework.trim()) errors.push('Blueprint framework must be non-empty.');

    const validator = new GeneratorEngine();
    for (const tpl of composed.templates) {
      const result = validator.validateTemplate(tpl);
      if (!result.valid) {
        for (const err of result.errors) {
          errors.push(`Template "${tpl.id}": ${err}`);
        }
      }
    }

    return {
      valid: errors.length === 0,
      blueprintId,
      errors,
    };
  }

  public async applyToProject(
    blueprintId: string,
    projectId: string,
    deps: {
      readonly projectManager: ProjectManager;
      readonly capabilityRegistry: CapabilityRegistry;
      readonly generator: GeneratorEngine;
      readonly principal?: SecurityPrincipal;
    },
    params: Readonly<Record<string, unknown>> = {},
    options: {
      readonly dryRun?: boolean;
      readonly conflictStrategy?: ConflictStrategy;
      readonly token?: CancellationToken;
    } = {},
  ): Promise<BlueprintApplyReport> {
    options.token?.throwIfCancelled();
    const composed = this.compose(blueprintId);
    const project = deps.projectManager.get(
      projectId,
      deps.principal ? { principal: deps.principal } : {},
    );
    if (!project) {
      throw new OperationalError(`Project "${projectId}" does not exist.`, {
        code: 'PROJECT_NOT_FOUND',
      });
    }

    options.token?.throwIfCancelled();
    const enabledCapabilities = options.dryRun
      ? composed.capabilities
      : await deps.capabilityRegistry.enableForProject(
          deps.projectManager,
          projectId,
          composed.capabilities,
          deps.principal ? { principal: deps.principal } : {},
        );

    const fs = deps.projectManager.getFilesystem(projectId);
    const mergedParams = {
      projectName: project.name,
      projectSlug: project.slug,
      framework: composed.framework,
      ...composed.defaultParams,
      ...params,
    };

    const templateReports: GenerationReport[] = [];
    const dependencies: Record<string, string> = {};
    copySafeStringEntries(dependencies, composed.dependencies);
    const devDependencies: Record<string, string> = {};
    copySafeStringEntries(devDependencies, composed.devDependencies);
    const postActions: TemplatePostAction[] = [];

    for (const tpl of composed.templates) {
      options.token?.throwIfCancelled();
      deps.generator.registerTemplate(tpl);
      const report = await deps.generator.generate(tpl.id, mergedParams, fs, {
        ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        ...(options.conflictStrategy ? { conflictStrategy: options.conflictStrategy } : {}),
        ...(deps.principal ? { principal: deps.principal } : {}),
        ...(options.token ? { token: options.token } : {}),
      });
      templateReports.push(report);
      copySafeStringEntries(dependencies, report.dependencies);
      copySafeStringEntries(devDependencies, report.devDependencies);
      postActions.push(...report.postActions);
    }

    return {
      blueprintId,
      projectId,
      enabledCapabilities,
      modules: composed.modules ? [...composed.modules] : [],
      dependencies,
      devDependencies,
      postActions,
      templateReports,
    };
  }
}

export function createBuiltinBlueprints(): readonly BlueprintDefinition[] {
  const baseHealthTemplate: TemplateDefinition = {
    id: 'tpl-base-health',
    name: 'Health & Manifest Base',
    version: '1.0.0',
    parameters: [{ name: 'projectName', type: 'string', required: true }],
    files: [
      {
        path: 'src/health.ts',
        content: `export const SERVICE_NAME = '{{projectName}}';\nexport function getHealth() {\n  return { service: SERVICE_NAME, status: 'ok' as const };\n}\n`,
      },
    ],
  };

  return [
    {
      id: 'api-service',
      name: 'Node ESM API Service',
      version: '1.0.0',
      category: 'api',
      description: 'Typed API service baseline with route registry and health check.',
      framework: 'nodejs',
      capabilities: ['core:telemetry', 'security:rbac'],
      modules: ['health', 'routing'],
      devDependencies: { typescript: '^5.7.0' },
      frameworkRequirements: { node: '>=20.0.0' },
      templates: [
        baseHealthTemplate,
        {
          id: 'tpl-api-routes',
          name: 'API Service Routes',
          version: '1.0.0',
          parameters: [
            { name: 'projectName', type: 'string', required: true },
            { name: 'includeAuth', type: 'boolean', defaultValue: true },
          ],
          files: [
            {
              path: 'src/routes.ts',
              content: `import { getHealth } from './health.ts';\n{{#if includeAuth}}// RBAC middleware verified before route dispatch\n{{/if}}export const routes = {\n  '/health': () => getHealth(),\n};\n`,
            },
          ],
        },
      ],
    },
    {
      id: 'saas-dashboard',
      name: 'React + Vite SaaS Dashboard',
      version: '1.0.0',
      category: 'saas',
      description: 'Frontend SaaS workspace extending the base health module.',
      framework: 'react-vite',
      extends: 'api-service',
      capabilities: ['ui:workspace'],
      modules: ['workspace-shell'],
      dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
      devDependencies: { vite: '^6.0.0' },
      templates: [
        {
          id: 'tpl-saas-shell',
          name: 'SaaS App Shell',
          version: '1.0.0',
          parameters: [{ name: 'projectName', type: 'string', required: true }],
          files: [
            {
              path: 'src/App.tsx',
              content: `export function App() {\n  return <main data-app="{{projectSlug}}"><h1>{{projectName}}</h1></main>;\n}\n`,
            },
          ],
        },
      ],
    },
    {
      id: 'blog-cms',
      name: 'Content & Blog CMS',
      version: '1.0.0',
      category: 'cms',
      description: 'Content collection schema and static renderer template.',
      framework: 'nextjs',
      capabilities: ['content:collections'],
      modules: ['collections'],
      dependencies: { next: '^15.0.0', react: '^19.0.0' },
      templates: [
        {
          id: 'tpl-blog-cms',
          name: 'Blog Collection Model',
          version: '1.0.0',
          parameters: [{ name: 'projectName', type: 'string', required: true }],
          files: [
            {
              path: 'src/collections/posts.ts',
              content: `export interface BlogPost {\n  readonly slug: string;\n  readonly title: string;\n  readonly publishedAt: string;\n}\nexport const siteTitle = '{{projectName}}';\n`,
            },
          ],
        },
      ],
    },
    {
      id: 'ecommerce-store',
      name: 'E-Commerce Storefront',
      version: '1.0.0',
      category: 'ecommerce',
      description: 'Product catalog and cart baseline extending the content CMS blueprint.',
      framework: 'nextjs',
      extends: 'blog-cms',
      capabilities: ['ui:workspace', 'commerce:catalog'],
      modules: ['catalog', 'cart'],
      dependencies: { 'react-dom': '^19.0.0' },
      devDependencies: { typescript: '^5.7.0' },
      frameworkRequirements: { node: '>=20.0.0', next: '>=15.0.0' },
      defaultParams: { currency: 'USD' },
      templates: [
        {
          id: 'tpl-ecommerce-store',
          name: 'Storefront Catalog & Cart',
          version: '1.0.0',
          parameters: [
            { name: 'projectName', type: 'string', required: true },
            { name: 'currency', type: 'string', defaultValue: 'USD' },
          ],
          directories: ['src/catalog', 'src/cart', 'public/products'],
          files: [
            {
              path: 'src/catalog/products.ts',
              content: `export interface Product {\n  readonly id: string;\n  readonly sku: string;\n  readonly title: string;\n  readonly priceCents: number;\n  readonly currency: string;\n}\n\nexport const STORE_NAME = '{{projectName}}';\nexport const DEFAULT_CURRENCY = '{{currency}}';\n`,
            },
            {
              path: 'src/cart/store.ts',
              content: `export interface CartItem {\n  readonly productId: string;\n  readonly quantity: number;\n}\n\nexport function countCartItems(items: readonly CartItem[]): number {\n  return items.reduce((sum, item) => sum + item.quantity, 0);\n}\n`,
            },
          ],
          postActions: [
            {
              id: 'install-storefront-deps',
              kind: 'install-dependencies',
              description: 'Install storefront packages before launching the dev server.',
            },
          ],
        },
      ],
    },
    {
      id: 'business-site',
      name: 'Business Marketing Website',
      version: '1.0.0',
      category: 'business-website',
      description: 'Responsive company site scaffold with landing page and SEO metadata.',
      framework: 'react-vite',
      capabilities: ['content:collections', 'marketing:pages'],
      modules: ['pages', 'seo'],
      dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
      devDependencies: { vite: '^6.0.0', typescript: '^5.7.0' },
      defaultParams: { includeContact: true },
      templates: [
        {
          id: 'tpl-business-site',
          name: 'Business Landing & SEO',
          version: '1.0.0',
          parameters: [
            { name: 'projectName', type: 'string', required: true },
            { name: 'includeContact', type: 'boolean', defaultValue: true },
          ],
          directories: ['src/pages', 'src/seo', 'public/media'],
          files: [
            {
              path: 'src/pages/Home.tsx',
              content: `export function HomePage() {\n  return (\n    <main>\n      <h1>{{projectName}}</h1>\n      {{#if includeContact}}<section id="contact">Contact our team</section>{{else}}<p>Overview</p>{{/if}}\n    </main>\n  );\n}\n`,
            },
            {
              path: 'src/seo/metadata.ts',
              content: `export const siteMetadata = {\n  title: '{{projectName}}',\n  slug: '{{projectSlug}}',\n} as const;\n`,
            },
          ],
          postActions: [
            {
              id: 'install-site-deps',
              kind: 'install-dependencies',
              description: 'Install site dependencies before building.',
            },
          ],
        },
      ],
    },
  ];
}
