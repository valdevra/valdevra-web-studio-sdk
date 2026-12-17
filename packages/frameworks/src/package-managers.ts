/**
 * Universal package manager adapter contracts and honest manifest detectors.
 * Package installation always requires an external execution provider; the browser
 * only inspects manifests and lockfile presence.
 */

import { isPlainObject, safeJsonParse } from '@valdevra/utilities';
import { OperationalError } from '@valdevra/core';

export interface DependencyManifestInfo {
  readonly packageManagerId: string;
  readonly manifestFiles: readonly string[];
  readonly lockFiles: readonly string[];
  readonly dependencies: readonly { readonly name: string; readonly version?: string; readonly dev?: boolean }[];
  readonly warnings: readonly string[];
}

export interface PackageManagerCapabilities {
  readonly detect: boolean;
  readonly inspectManifest: boolean;
  readonly supportsInstallInBrowser: false;
  readonly requiresExternalExecution: true;
}

export interface PackageManagerAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly languageIds: readonly string[];
  readonly manifestFiles: readonly string[];
  readonly lockFiles: readonly string[];
  readonly installCommand: string;
  readonly capabilities: PackageManagerCapabilities;
  detect(files: readonly string[]): {
    readonly matched: boolean;
    readonly confidence: number;
    readonly manifestFiles: readonly string[];
    readonly lockFiles: readonly string[];
  };
  inspectManifest?(
    manifestPath: string,
    content: string,
  ): readonly { readonly name: string; readonly version?: string; readonly dev?: boolean }[];
}

function getBaseName(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const slash = normalized.lastIndexOf('/');
  return (slash === -1 ? normalized : normalized.slice(slash + 1)).toLowerCase();
}

function matchesPattern(baseName: string, pattern: string): boolean {
  const lower = pattern.toLowerCase();
  if (lower.startsWith('*')) {
    return baseName.endsWith(lower.slice(1));
  }
  return baseName === lower;
}

function parseJsonDependencies(
  content: string,
  prodKey: string,
  devKey: string,
): readonly { readonly name: string; readonly version?: string; readonly dev?: boolean }[] {
  const parsedResult = safeJsonParse<unknown>(content);
  if (!parsedResult.ok || !isPlainObject(parsedResult.value)) {
    return [];
  }
  const parsed = parsedResult.value;
  const deps: { readonly name: string; readonly version?: string; readonly dev?: boolean }[] = [];
  const prod = Object.prototype.hasOwnProperty.call(parsed, prodKey) ? parsed[prodKey] : undefined;
  if (isPlainObject(prod)) {
    for (const [name, version] of Object.entries(prod)) {
      deps.push({ name, ...(typeof version === 'string' ? { version } : {}), dev: false });
    }
  }
  const dev = Object.prototype.hasOwnProperty.call(parsed, devKey) ? parsed[devKey] : undefined;
  if (isPlainObject(dev)) {
    for (const [name, version] of Object.entries(dev)) {
      deps.push({ name, ...(typeof version === 'string' ? { version } : {}), dev: true });
    }
  }
  return deps;
}

function parseRequirementsTxt(
  content: string,
): readonly { readonly name: string; readonly version?: string; readonly dev?: boolean }[] {
  const deps: { readonly name: string; readonly version?: string; readonly dev?: boolean }[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('-')) continue;
    const match = /^([A-Za-z0-9_.-]+(?:\[[^\]]+\])?)\s*([=<>!~].*)?$/.exec(line);
    if (!match?.[1]) continue;
    const version = match[2]?.trim();
    deps.push({ name: match[1], ...(version ? { version } : {}), dev: false });
  }
  return deps;
}

function parseCargoToml(
  content: string,
): readonly { readonly name: string; readonly version?: string; readonly dev?: boolean }[] {
  const deps: { readonly name: string; readonly version?: string; readonly dev?: boolean }[] = [];
  let section: 'none' | 'deps' | 'dev' = 'none';
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      if (line === '[dependencies]') section = 'deps';
      else if (line === '[dev-dependencies]') section = 'dev';
      else section = 'none';
      continue;
    }
    if (section === 'none') continue;
    const match = /^([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/.exec(line);
    if (match?.[1]) {
      const version = match[2] ?? match[3];
      deps.push({ name: match[1], ...(version ? { version } : {}), dev: section === 'dev' });
    }
  }
  return deps;
}

function parseGoMod(
  content: string,
): readonly { readonly name: string; readonly version?: string; readonly dev?: boolean }[] {
  const deps: { readonly name: string; readonly version?: string; readonly dev?: boolean }[] = [];
  let inBlock = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/\/\/.*$/, '').trim();
    if (!line) continue;
    if (/^require\s*\($/.test(line)) {
      inBlock = true;
      continue;
    }
    if (inBlock && line === ')') {
      inBlock = false;
      continue;
    }
    const target = line.startsWith('require ') ? line.slice('require '.length).trim() : inBlock ? line : '';
    if (!target) continue;
    const parts = target.split(/\s+/);
    if (parts[0] && parts[1]) {
      deps.push({ name: parts[0], version: parts[1], dev: false });
    }
  }
  return deps;
}

interface DeclarativePmSpec {
  readonly id: string;
  readonly displayName: string;
  readonly languageIds: readonly string[];
  readonly manifestFiles: readonly string[];
  readonly lockFiles: readonly string[];
  readonly installCommand: string;
  readonly requireLockFile?: boolean;
  readonly inspectManifest?: PackageManagerAdapter['inspectManifest'];
}

function createDeclarativePmAdapter(spec: DeclarativePmSpec): PackageManagerAdapter {
  return {
    id: spec.id,
    displayName: spec.displayName,
    languageIds: spec.languageIds,
    manifestFiles: spec.manifestFiles,
    lockFiles: spec.lockFiles,
    installCommand: spec.installCommand,
    capabilities: {
      detect: true,
      inspectManifest: Boolean(spec.inspectManifest),
      supportsInstallInBrowser: false,
      requiresExternalExecution: true,
    },
    detect(files: readonly string[]) {
      const matchedManifests: string[] = [];
      const matchedLocks: string[] = [];
      for (const file of files) {
        const normalized = file.replaceAll('\\', '/').replace(/^\.\//, '');
        const base = getBaseName(normalized);
        if (spec.manifestFiles.some((p) => matchesPattern(base, p))) {
          matchedManifests.push(normalized);
        }
        if (spec.lockFiles.some((p) => matchesPattern(base, p))) {
          matchedLocks.push(normalized);
        }
      }
      if (spec.requireLockFile && matchedLocks.length === 0) {
        return { matched: false, confidence: 0, manifestFiles: matchedManifests, lockFiles: matchedLocks };
      }
      const matched = matchedManifests.length > 0 || matchedLocks.length > 0;
      const confidence =
        matchedLocks.length > 0 && matchedManifests.length > 0
          ? 0.98
          : matchedLocks.length > 0
            ? 0.9
            : matchedManifests.length > 0
              ? 0.72
              : 0;
      return { matched, confidence, manifestFiles: matchedManifests, lockFiles: matchedLocks };
    },
    ...(spec.inspectManifest ? { inspectManifest: spec.inspectManifest } : {}),
  };
}

const BUILTIN_PM_SPECS: readonly DeclarativePmSpec[] = [
  {
    id: 'pnpm',
    displayName: 'pnpm',
    languageIds: ['javascript', 'typescript'],
    manifestFiles: ['package.json'],
    lockFiles: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'],
    installCommand: 'pnpm install',
    requireLockFile: true,
    inspectManifest: (_path, content) => parseJsonDependencies(content, 'dependencies', 'devDependencies'),
  },
  {
    id: 'yarn',
    displayName: 'Yarn',
    languageIds: ['javascript', 'typescript'],
    manifestFiles: ['package.json'],
    lockFiles: ['yarn.lock'],
    installCommand: 'yarn install',
    requireLockFile: true,
    inspectManifest: (_path, content) => parseJsonDependencies(content, 'dependencies', 'devDependencies'),
  },
  {
    id: 'npm',
    displayName: 'npm',
    languageIds: ['javascript', 'typescript'],
    manifestFiles: ['package.json'],
    lockFiles: ['package-lock.json', 'npm-shrinkwrap.json'],
    installCommand: 'npm install',
    inspectManifest: (_path, content) => parseJsonDependencies(content, 'dependencies', 'devDependencies'),
  },
  {
    id: 'poetry',
    displayName: 'Poetry',
    languageIds: ['python'],
    manifestFiles: ['pyproject.toml'],
    lockFiles: ['poetry.lock'],
    installCommand: 'poetry install',
    requireLockFile: true,
  },
  {
    id: 'pip',
    displayName: 'pip / pyproject',
    languageIds: ['python'],
    manifestFiles: ['requirements.txt', 'pyproject.toml', 'setup.py'],
    lockFiles: ['requirements.lock'],
    installCommand: 'pip install -r requirements.txt',
    inspectManifest: (manifestPath, content) =>
      getBaseName(manifestPath).endsWith('.txt') ? parseRequirementsTxt(content) : [],
  },
  {
    id: 'cargo',
    displayName: 'Cargo',
    languageIds: ['rust'],
    manifestFiles: ['Cargo.toml'],
    lockFiles: ['Cargo.lock'],
    installCommand: 'cargo fetch',
    inspectManifest: (_path, content) => parseCargoToml(content),
  },
  {
    id: 'go-modules',
    displayName: 'Go Modules',
    languageIds: ['go'],
    manifestFiles: ['go.mod'],
    lockFiles: ['go.sum'],
    installCommand: 'go mod download',
    inspectManifest: (_path, content) => parseGoMod(content),
  },
  {
    id: 'maven',
    displayName: 'Apache Maven',
    languageIds: ['java'],
    manifestFiles: ['pom.xml'],
    lockFiles: [],
    installCommand: 'mvn dependency:resolve',
  },
  {
    id: 'gradle',
    displayName: 'Gradle',
    languageIds: ['java'],
    manifestFiles: ['build.gradle', 'build.gradle.kts'],
    lockFiles: ['gradle.lockfile'],
    installCommand: 'gradle dependencies',
  },
  {
    id: 'composer',
    displayName: 'Composer',
    languageIds: ['php'],
    manifestFiles: ['composer.json'],
    lockFiles: ['composer.lock'],
    installCommand: 'composer install',
    inspectManifest: (_path, content) => parseJsonDependencies(content, 'require', 'require-dev'),
  },
  {
    id: 'bundler',
    displayName: 'Bundler',
    languageIds: ['ruby'],
    manifestFiles: ['Gemfile'],
    lockFiles: ['Gemfile.lock'],
    installCommand: 'bundle install',
  },
  {
    id: 'nuget',
    displayName: 'NuGet / dotnet',
    languageIds: ['csharp'],
    manifestFiles: ['*.csproj', 'packages.config', 'Directory.Packages.props'],
    lockFiles: ['packages.lock.json'],
    installCommand: 'dotnet restore',
  },
];

export class PackageManagerRegistry {
  private readonly adapters = new Map<string, PackageManagerAdapter>();

  public register(adapter: PackageManagerAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  public get(id: string): PackageManagerAdapter | undefined {
    return this.adapters.get(id);
  }

  public require(id: string): PackageManagerAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new OperationalError(`Package manager adapter "${id}" is not registered.`, {
        code: 'PACKAGE_MANAGER_NOT_FOUND',
        metadata: { packageManagerId: id },
      });
    }
    return adapter;
  }

  public list(): readonly PackageManagerAdapter[] {
    return [...this.adapters.values()];
  }

  public detectAll(files: readonly string[]): readonly {
    readonly adapter: PackageManagerAdapter;
    readonly confidence: number;
    readonly manifestFiles: readonly string[];
    readonly lockFiles: readonly string[];
  }[] {
    const matches: {
      readonly adapter: PackageManagerAdapter;
      readonly confidence: number;
      readonly manifestFiles: readonly string[];
      readonly lockFiles: readonly string[];
    }[] = [];

    for (const adapter of this.adapters.values()) {
      const result = adapter.detect(files);
      if (result.matched) {
        matches.push({
          adapter,
          confidence: result.confidence,
          manifestFiles: result.manifestFiles,
          lockFiles: result.lockFiles,
        });
      }
    }

    const hasLockfileJsPm = matches.some(
      (m) => (m.adapter.id === 'pnpm' || m.adapter.id === 'yarn') && m.lockFiles.length > 0,
    );
    const hasPoetry = matches.some((m) => m.adapter.id === 'poetry' && m.lockFiles.length > 0);

    const filtered = matches.filter((m) => {
      if (m.adapter.id === 'npm' && m.lockFiles.length === 0 && hasLockfileJsPm) {
        return false;
      }
      if (
        m.adapter.id === 'pip' &&
        m.lockFiles.length === 0 &&
        hasPoetry &&
        m.manifestFiles.every((f) => getBaseName(f) === 'pyproject.toml')
      ) {
        return false;
      }
      return true;
    });

    filtered.sort((a, b) => b.confidence - a.confidence);
    return filtered;
  }
}

export function createDefaultPackageManagerRegistry(): PackageManagerRegistry {
  const registry = new PackageManagerRegistry();
  for (const spec of BUILTIN_PM_SPECS) {
    registry.register(createDeclarativePmAdapter(spec));
  }
  return registry;
}
