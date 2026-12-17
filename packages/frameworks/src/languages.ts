/**
 * Universal programming language registry and honest adapter contracts.
 * Every adapter reports exact actual capabilities — never claims browser-side
 * compilation or execution for native, JVM, or backend languages.
 */

import { OperationalError } from '@valdevra/core';

export type LanguageCategory =
  | 'web'
  | 'backend'
  | 'systems'
  | 'jvm'
  | 'microsoft'
  | 'apple'
  | 'application'
  | 'data'
  | 'scripting'
  | 'other';

export interface LanguageCapabilities {
  readonly detect: boolean;
  readonly listSourceFiles: boolean;
  readonly inspectProject: boolean;
  readonly parseDiagnostics: boolean;
  readonly format: boolean;
  readonly refactor: boolean;
  readonly build: boolean;
  readonly execute: boolean;
  readonly languageServer: boolean;
  readonly requiresExternalExecution: boolean;
}

export interface LanguageInspectionInput {
  readonly files: readonly string[];
  readonly readFile?: (path: string) => Promise<string | undefined> | string | undefined;
}

export interface LanguageInspectionResult {
  readonly languageId: string;
  readonly sourceFiles: readonly string[];
  readonly configFiles: readonly string[];
  readonly detectedVersion?: string;
  readonly notes: readonly string[];
}

export interface LanguageAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly categories: readonly LanguageCategory[];
  readonly extensions: readonly string[];
  readonly configFiles: readonly string[];
  readonly toolchainHints: readonly string[];
  readonly defaultRuntime?: string;
  readonly capabilities: LanguageCapabilities;
  readonly capabilityNote: string;
  detect(files: readonly string[]): {
    readonly matched: boolean;
    readonly confidence: number;
    readonly sourceFiles: readonly string[];
    readonly configFiles: readonly string[];
  };
  inspectProject(input: LanguageInspectionInput): Promise<LanguageInspectionResult> | LanguageInspectionResult;
}

function normalizePath(filePath: string): string {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '');
}

function getBaseName(filePath: string): string {
  const normalized = normalizePath(filePath);
  const slash = normalized.lastIndexOf('/');
  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

function getExtension(filePath: string): string {
  const base = getBaseName(filePath).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot);
}

interface DeclarativeLanguageSpec {
  readonly id: string;
  readonly displayName: string;
  readonly categories: readonly LanguageCategory[];
  readonly extensions: readonly string[];
  readonly configFiles: readonly string[];
  readonly toolchainHints: readonly string[];
  readonly defaultRuntime?: string;
  readonly requiresExternalExecution: boolean;
  readonly capabilityNote: string;
}

function createDeclarativeLanguageAdapter(spec: DeclarativeLanguageSpec): LanguageAdapter {
  const extSet = new Set(spec.extensions.map((ext) => ext.toLowerCase()));
  const cfgExact = new Set(spec.configFiles.filter((c) => !c.startsWith('*')).map((c) => c.toLowerCase()));
  const cfgSuffixes = spec.configFiles
    .filter((c) => c.startsWith('*'))
    .map((c) => c.slice(1).toLowerCase());

  const capabilities: LanguageCapabilities = {
    detect: true,
    listSourceFiles: true,
    inspectProject: true,
    parseDiagnostics: false,
    format: false,
    refactor: false,
    build: false,
    execute: false,
    languageServer: false,
    requiresExternalExecution: spec.requiresExternalExecution,
  };

  function detect(files: readonly string[]) {
    const sourceFiles: string[] = [];
    const configFiles: string[] = [];

    for (const raw of files) {
      const normalized = normalizePath(raw);
      const baseLower = getBaseName(normalized).toLowerCase();
      const ext = getExtension(normalized);

      if (ext && extSet.has(ext)) {
        sourceFiles.push(normalized);
      }
      if (cfgExact.has(baseLower) || cfgSuffixes.some((suffix) => baseLower.endsWith(suffix))) {
        configFiles.push(normalized);
      }
    }

    const matched = sourceFiles.length > 0 || configFiles.length > 0;
    let confidence = 0;
    if (sourceFiles.length > 0 && configFiles.length > 0) {
      confidence = 0.95;
    } else if (sourceFiles.length > 0) {
      confidence = Math.min(0.9, 0.7 + Math.min(sourceFiles.length, 5) * 0.04);
    } else if (configFiles.length > 0) {
      confidence = 0.65;
    }

    return { matched, confidence, sourceFiles, configFiles };
  }

  return {
    id: spec.id,
    displayName: spec.displayName,
    categories: spec.categories,
    extensions: spec.extensions,
    configFiles: spec.configFiles,
    toolchainHints: spec.toolchainHints,
    ...(spec.defaultRuntime !== undefined ? { defaultRuntime: spec.defaultRuntime } : {}),
    capabilities,
    capabilityNote: spec.capabilityNote,
    detect,
    inspectProject(input: LanguageInspectionInput): LanguageInspectionResult {
      const match = detect(input.files);
      const notes: string[] = [spec.capabilityNote];
      if (match.sourceFiles.length === 0 && match.configFiles.length > 0) {
        notes.push(`Detected via configuration files only (${match.configFiles.join(', ')}).`);
      }
      return {
        languageId: spec.id,
        sourceFiles: match.sourceFiles,
        configFiles: match.configFiles,
        notes,
      };
    },
  };
}

export const BUILTIN_LANGUAGE_SPECS: readonly DeclarativeLanguageSpec[] = [
  {
    id: 'typescript',
    displayName: 'TypeScript',
    categories: ['web', 'backend'],
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    configFiles: ['tsconfig.json', 'tsconfig.base.json', 'tsconfig.app.json'],
    toolchainHints: ['tsc', 'esbuild', 'vite', 'tsx'],
    defaultRuntime: 'browser-or-node',
    requiresExternalExecution: false,
    capabilityNote:
      'Browser-side detection and inspection supported. Type-checking, bundling, and Node execution require a configured toolchain or external execution provider.',
  },
  {
    id: 'javascript',
    displayName: 'JavaScript',
    categories: ['web', 'backend', 'scripting'],
    extensions: ['.js', '.jsx', '.mjs', '.cjs'],
    configFiles: ['jsconfig.json', 'package.json'],
    toolchainHints: ['node', 'vite', 'esbuild'],
    defaultRuntime: 'browser-or-node',
    requiresExternalExecution: false,
    capabilityNote:
      'Browser-side detection and inspection supported. Arbitrary script execution is disabled by default; server-side Node execution requires an external execution provider.',
  },
  {
    id: 'html',
    displayName: 'HTML',
    categories: ['web'],
    extensions: ['.html', '.htm'],
    configFiles: [],
    toolchainHints: ['vite', 'browser-preview'],
    defaultRuntime: 'browser',
    requiresExternalExecution: false,
    capabilityNote: 'Browser-side detection and source inspection supported.',
  },
  {
    id: 'css',
    displayName: 'CSS',
    categories: ['web'],
    extensions: ['.css', '.scss', '.sass', '.less'],
    configFiles: ['postcss.config.js', 'postcss.config.mjs', 'tailwind.config.js', 'tailwind.config.ts'],
    toolchainHints: ['postcss', 'tailwindcss', 'sass'],
    defaultRuntime: 'browser',
    requiresExternalExecution: false,
    capabilityNote: 'Browser-side detection and source inspection supported; preprocessors require a toolchain adapter.',
  },
  {
    id: 'python',
    displayName: 'Python',
    categories: ['backend', 'data', 'scripting'],
    extensions: ['.py', '.pyi', '.pyw'],
    configFiles: ['pyproject.toml', 'requirements.txt', 'setup.py', 'setup.cfg', 'Pipfile', '.python-version'],
    toolchainHints: ['python3', 'pip', 'poetry', 'uv', 'pytest', 'ruff'],
    defaultRuntime: 'python',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and manifest inspection only in the browser. Installing packages, running pytest, and executing Python require an external execution provider.',
  },
  {
    id: 'go',
    displayName: 'Go',
    categories: ['backend', 'systems'],
    extensions: ['.go'],
    configFiles: ['go.mod', 'go.sum', 'go.work'],
    toolchainHints: ['go', 'gofmt', 'golangci-lint'],
    defaultRuntime: 'go',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and inspection only in the browser. Compiling and executing Go modules require an external execution provider.',
  },
  {
    id: 'rust',
    displayName: 'Rust',
    categories: ['systems', 'backend'],
    extensions: ['.rs'],
    configFiles: ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml'],
    toolchainHints: ['cargo', 'rustc', 'rustfmt', 'clippy'],
    defaultRuntime: 'native',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and inspection only in the browser. Cargo builds, tests, and native binaries require an external execution provider.',
  },
  {
    id: 'java',
    displayName: 'Java',
    categories: ['jvm', 'backend'],
    extensions: ['.java'],
    configFiles: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts'],
    toolchainHints: ['javac', 'java', 'mvn', 'gradle'],
    defaultRuntime: 'jvm',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and inspection only in the browser. JVM compilation and execution require an external execution provider.',
  },
  {
    id: 'csharp',
    displayName: 'C#',
    categories: ['microsoft', 'backend', 'application'],
    extensions: ['.cs', '.csx'],
    configFiles: ['*.csproj', '*.sln', 'global.json', 'Directory.Build.props'],
    toolchainHints: ['dotnet', 'nuget'],
    defaultRuntime: 'dotnet',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and inspection only in the browser. .NET builds and execution require an external execution provider.',
  },
  {
    id: 'php',
    displayName: 'PHP',
    categories: ['backend', 'web'],
    extensions: ['.php', '.phtml'],
    configFiles: ['composer.json', 'composer.lock', 'phpunit.xml', 'phpunit.xml.dist'],
    toolchainHints: ['php', 'composer', 'phpunit'],
    defaultRuntime: 'php',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and inspection only in the browser. Composer operations and PHP execution require an external execution provider.',
  },
  {
    id: 'ruby',
    displayName: 'Ruby',
    categories: ['backend', 'scripting'],
    extensions: ['.rb', '.rake', '.gemspec'],
    configFiles: ['Gemfile', 'Gemfile.lock', 'Rakefile', '.ruby-version'],
    toolchainHints: ['ruby', 'bundle', 'rspec'],
    defaultRuntime: 'ruby',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and inspection only in the browser. Bundler and Ruby execution require an external execution provider.',
  },
  {
    id: 'sql',
    displayName: 'SQL',
    categories: ['data'],
    extensions: ['.sql'],
    configFiles: [],
    toolchainHints: ['psql', 'sqlite3', 'mysql'],
    defaultRuntime: 'database',
    requiresExternalExecution: true,
    capabilityNote:
      'Detection and source inspection only in the browser. Executing SQL requires an authorized DatabaseAdapter or external execution provider.',
  },
];

export class LanguageRegistry {
  private readonly adapters = new Map<string, LanguageAdapter>();

  public register(adapter: LanguageAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  public unregister(id: string): boolean {
    return this.adapters.delete(id);
  }

  public get(id: string): LanguageAdapter | undefined {
    return this.adapters.get(id);
  }

  public require(id: string): LanguageAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new OperationalError(`Language adapter "${id}" is not registered.`, {
        code: 'LANGUAGE_ADAPTER_NOT_FOUND',
        metadata: { languageId: id },
      });
    }
    return adapter;
  }

  public list(filter?: { readonly category?: LanguageCategory }): readonly LanguageAdapter[] {
    const all = [...this.adapters.values()];
    if (!filter?.category) return all;
    return all.filter((adapter) => adapter.categories.includes(filter.category!));
  }

  public findByExtension(extension: string): LanguageAdapter | undefined {
    const normalized = extension.startsWith('.') ? extension.toLowerCase() : `.${extension.toLowerCase()}`;
    for (const adapter of this.adapters.values()) {
      if (adapter.extensions.includes(normalized)) {
        return adapter;
      }
    }
    return undefined;
  }
}

export function createDefaultLanguageRegistry(): LanguageRegistry {
  const registry = new LanguageRegistry();
  for (const spec of BUILTIN_LANGUAGE_SPECS) {
    registry.register(createDeclarativeLanguageAdapter(spec));
  }
  return registry;
}
