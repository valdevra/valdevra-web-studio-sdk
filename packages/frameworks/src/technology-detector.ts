/**
 * Structured multi-language technology detector producing honest TechnologyProfile
 * reports with explicit uncertainty, unknown extensions, and external execution notices.
 */

import { isPlainObject, safeJsonParse } from '@valdevra/utilities';
import type { FrameworkAdapter, FrameworkDetectionInput, FrameworkRegistry } from './contracts.ts';
import type { LanguageAdapter, LanguageRegistry } from './languages.ts';
import type { DependencyManifestInfo, PackageManagerAdapter, PackageManagerRegistry } from './package-managers.ts';

export interface DetectedLanguage {
  readonly id: string;
  readonly displayName: string;
  readonly confidence: number;
  readonly sourceFiles: readonly string[];
  readonly configFiles: readonly string[];
  readonly capabilities: LanguageAdapter['capabilities'];
  readonly capabilityNote: string;
}

export interface DetectedFramework {
  readonly id: string;
  readonly displayName: string;
  readonly confidence: number;
  readonly reason: string;
  readonly availability: FrameworkAdapter['availability'];
  readonly detectedVersion?: string;
}

export interface DetectedPackageManager {
  readonly id: string;
  readonly displayName: string;
  readonly confidence: number;
  readonly manifestFiles: readonly string[];
  readonly lockFiles: readonly string[];
  readonly installCommand: string;
  readonly capabilities: PackageManagerAdapter['capabilities'];
}

export interface TechnologyDetectionInput extends FrameworkDetectionInput {
  readonly readFile?: (path: string) => Promise<string | undefined> | string | undefined;
}

export interface TechnologyProfile {
  readonly totalFiles: number;
  readonly languages: readonly DetectedLanguage[];
  readonly frameworks: readonly DetectedFramework[];
  readonly packageManagers: readonly DetectedPackageManager[];
  readonly manifests: readonly DependencyManifestInfo[];
  readonly buildSystems: readonly string[];
  readonly testingTools: readonly string[];
  readonly deploymentConfigs: readonly string[];
  readonly runtimeRequirements: readonly string[];
  readonly requiresExternalExecution: boolean;
  readonly externalExecutionReasons: readonly string[];
  readonly unknownExtensions: readonly string[];
  readonly warnings: readonly string[];
}

const KNOWN_NON_LANGUAGE_EXTENSIONS = new Set([
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.md',
  '.mdx',
  '.txt',
  '.env',
  '.lock',
  '.sum',
  '.mod',
  '.ini',
  '.cfg',
  '.conf',
  '.properties',
  '.csproj',
  '.sln',
  '.props',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.map',
  '.log',
  '.csv',
  '.example',
  '.dist',
  '.gitignore',
  '.dockerignore',
  '.editorconfig',
  '.npmrc',
  '.nvmrc',
]);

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

function detectSignals(files: readonly string[], packageJson?: FrameworkDetectionInput['packageJson']) {
  const buildSystems = new Set<string>();
  const testingTools = new Set<string>();
  const deploymentConfigs = new Set<string>();
  const deps: Record<string, string> = {
    ...(packageJson?.dependencies ?? {}),
    ...(packageJson?.devDependencies ?? {}),
  };

  for (const raw of files) {
    const normalized = normalizePath(raw);
    const lower = normalized.toLowerCase();
    const base = getBaseName(normalized).toLowerCase();

    if (base.startsWith('vite.config.')) buildSystems.add('Vite');
    if (base.startsWith('webpack.config.')) buildSystems.add('Webpack');
    if (base.startsWith('next.config.')) buildSystems.add('Next.js');
    if (base === 'tsconfig.json') buildSystems.add('TypeScript (tsc)');
    if (base === 'cargo.toml') buildSystems.add('Cargo');
    if (base === 'go.mod') buildSystems.add('Go toolchain');
    if (base === 'pom.xml') buildSystems.add('Maven');
    if (base === 'build.gradle' || base === 'build.gradle.kts') buildSystems.add('Gradle');
    if (base === 'makefile' || base === 'gnumakefile') buildSystems.add('Make');
    if (base === 'cmakelists.txt') buildSystems.add('CMake');
    if (base === 'pyproject.toml' || base === 'setup.py') buildSystems.add('Python build');
    if (base.endsWith('.csproj') || base.endsWith('.sln')) buildSystems.add('MSBuild / dotnet');

    if (base.startsWith('vitest.config.')) testingTools.add('Vitest');
    if (base.startsWith('jest.config.')) testingTools.add('Jest');
    if (base.startsWith('playwright.config.')) testingTools.add('Playwright');
    if (base === 'pytest.ini' || base === 'conftest.py') testingTools.add('pytest');
    if (base === 'phpunit.xml' || base === 'phpunit.xml.dist') testingTools.add('PHPUnit');
    if (base === '.rspec') testingTools.add('RSpec');
    if (base.endsWith('_test.go')) testingTools.add('go test');
    if (base.startsWith('test_') && base.endsWith('.py')) testingTools.add('pytest / unittest');
    if (base.endsWith('.test.ts') || base.endsWith('.test.tsx') || base.endsWith('.test.js')) {
      testingTools.add('JS/TS test suite');
    }

    if (base === 'dockerfile' || base.startsWith('dockerfile.')) deploymentConfigs.add('Docker');
    if (base === 'docker-compose.yml' || base === 'docker-compose.yaml' || base === 'compose.yaml') {
      deploymentConfigs.add('Docker Compose');
    }
    if (lower.startsWith('.github/workflows/') && (lower.endsWith('.yml') || lower.endsWith('.yaml'))) {
      deploymentConfigs.add('GitHub Actions');
    }
    if (base === 'vercel.json') deploymentConfigs.add('Vercel');
    if (base === 'netlify.toml') deploymentConfigs.add('Netlify');
    if (base === 'fly.toml') deploymentConfigs.add('Fly.io');
    if (base === 'firebase.json') deploymentConfigs.add('Firebase');
    if (lower.includes('k8s/') || lower.includes('kubernetes/') || base === 'chart.yaml') {
      deploymentConfigs.add('Kubernetes');
    }
    if (base.endsWith('.tf')) deploymentConfigs.add('Terraform');
  }

  if (deps['vitest']) testingTools.add('Vitest');
  if (deps['jest']) testingTools.add('Jest');
  if (deps['@playwright/test'] || deps['playwright']) testingTools.add('Playwright');
  if (deps['vite']) buildSystems.add('Vite');

  return {
    buildSystems: [...buildSystems].sort(),
    testingTools: [...testingTools].sort(),
    deploymentConfigs: [...deploymentConfigs].sort(),
  };
}

export class TechnologyDetector {
  private readonly languages: LanguageRegistry;
  private readonly frameworks: FrameworkRegistry;
  private readonly packageManagers: PackageManagerRegistry;

  constructor(deps: {
    readonly languages: LanguageRegistry;
    readonly frameworks: FrameworkRegistry;
    readonly packageManagers: PackageManagerRegistry;
  }) {
    this.languages = deps.languages;
    this.frameworks = deps.frameworks;
    this.packageManagers = deps.packageManagers;
  }

  public async detect(input: TechnologyDetectionInput): Promise<TechnologyProfile> {
    const normalizedFiles = input.files.map(normalizePath);
    const warnings: string[] = [];

    const detectedLanguages: DetectedLanguage[] = [];
    for (const adapter of this.languages.list()) {
      const match = adapter.detect(normalizedFiles);
      if (!match.matched) continue;
      // Avoid noisy JavaScript match when only package.json exists alongside TypeScript sources
      if (
        adapter.id === 'javascript' &&
        match.sourceFiles.length === 0 &&
        normalizedFiles.some((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
      ) {
        continue;
      }
      detectedLanguages.push({
        id: adapter.id,
        displayName: adapter.displayName,
        confidence: match.confidence,
        sourceFiles: match.sourceFiles,
        configFiles: match.configFiles,
        capabilities: adapter.capabilities,
        capabilityNote: adapter.capabilityNote,
      });
    }
    detectedLanguages.sort(
      (a, b) => b.sourceFiles.length - a.sourceFiles.length || b.confidence - a.confidence,
    );

    let effectivePackageJson = input.packageJson;
    if (!effectivePackageJson && input.readFile && normalizedFiles.includes('package.json')) {
      try {
        const rawPkg = await input.readFile('package.json');
        if (typeof rawPkg === 'string') {
          const parsedPkg = safeJsonParse<unknown>(rawPkg);
          if (parsedPkg.ok && isPlainObject(parsedPkg.value)) {
            effectivePackageJson = parsedPkg.value as FrameworkDetectionInput['packageJson'];
          } else if (!parsedPkg.ok) {
            warnings.push(`Could not parse package.json: ${parsedPkg.error}`);
          }
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        warnings.push(`Could not read package.json: ${detail}`);
      }
    }

    const frameworkInput: FrameworkDetectionInput = {
      files: normalizedFiles,
      ...(effectivePackageJson ? { packageJson: effectivePackageJson } : {}),
    };
    const detectedFrameworks: DetectedFramework[] = this.frameworks
      .detectAll(frameworkInput)
      .map(({ adapter, detection }) => {
        const version = adapter.detectVersion?.(frameworkInput);
        return {
          id: adapter.id,
          displayName: adapter.displayName,
          confidence: detection.confidence,
          reason: detection.reason,
          availability: adapter.availability,
          ...(version !== undefined ? { detectedVersion: version } : {}),
        };
      });

    const detectedPms: DetectedPackageManager[] = this.packageManagers
      .detectAll(normalizedFiles)
      .map(({ adapter, confidence, manifestFiles, lockFiles }) => ({
        id: adapter.id,
        displayName: adapter.displayName,
        confidence,
        manifestFiles,
        lockFiles,
        installCommand: adapter.installCommand,
        capabilities: adapter.capabilities,
      }));

    const manifests: DependencyManifestInfo[] = [];
    for (const pm of detectedPms) {
      const adapter = this.packageManagers.get(pm.id);
      const deps: { readonly name: string; readonly version?: string; readonly dev?: boolean }[] = [];
      const pmWarnings: string[] = [];
      if (adapter?.inspectManifest && input.readFile) {
        for (const manifestPath of pm.manifestFiles) {
          try {
            const content = await input.readFile(manifestPath);
            if (typeof content === 'string') {
              deps.push(...adapter.inspectManifest(manifestPath, content));
            }
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            const message = `Failed to read manifest "${manifestPath}": ${detail}`;
            pmWarnings.push(message);
            warnings.push(message);
          }
        }
      } else if (adapter && !adapter.inspectManifest && input.readFile) {
        pmWarnings.push(
          `Automatic dependency parsing is not built in for ${adapter.displayName}; inspect via an external execution provider.`,
        );
      }
      manifests.push({
        packageManagerId: pm.id,
        manifestFiles: pm.manifestFiles,
        lockFiles: pm.lockFiles,
        dependencies: deps,
        warnings: pmWarnings,
      });
    }

    const signals = detectSignals(normalizedFiles, effectivePackageJson);

    const runtimeRequirements = new Set<string>();
    const externalReasons = new Set<string>();
    for (const lang of detectedLanguages) {
      const adapter = this.languages.get(lang.id);
      if (adapter?.defaultRuntime) {
        runtimeRequirements.add(adapter.defaultRuntime);
      }
      if (lang.capabilities.requiresExternalExecution) {
        externalReasons.add(
          `${lang.displayName} requires an external execution provider for compilation/runtime execution.`,
        );
      }
    }
    if (detectedPms.length > 0) {
      externalReasons.add(
        `Dependency installation (${detectedPms.map((p) => p.id).join(', ')}) cannot execute inside the browser.`,
      );
    }

    const unknownExtensions = new Set<string>();
    for (const file of normalizedFiles) {
      const ext = getExtension(file);
      if (!ext) continue;
      if (KNOWN_NON_LANGUAGE_EXTENSIONS.has(ext)) continue;
      if (!this.languages.findByExtension(ext)) {
        unknownExtensions.add(ext);
      }
    }

    if (normalizedFiles.length === 0) {
      warnings.push('No files were supplied for inspection; technology profile is empty.');
    }
    if (detectedLanguages.length === 0 && normalizedFiles.length > 0) {
      warnings.push(
        'No registered programming language adapter matched the supplied files. Register a custom LanguageAdapter to extend detection.',
      );
    }
    if (unknownExtensions.size > 0) {
      warnings.push(
        `Unrecognized file extensions detected: ${[...unknownExtensions].sort().join(', ')}.`,
      );
    }

    return {
      totalFiles: normalizedFiles.length,
      languages: detectedLanguages,
      frameworks: detectedFrameworks,
      packageManagers: detectedPms,
      manifests,
      buildSystems: signals.buildSystems,
      testingTools: signals.testingTools,
      deploymentConfigs: signals.deploymentConfigs,
      runtimeRequirements: [...runtimeRequirements].sort(),
      requiresExternalExecution: externalReasons.size > 0,
      externalExecutionReasons: [...externalReasons],
      unknownExtensions: [...unknownExtensions].sort(),
      warnings,
    };
  }
}
