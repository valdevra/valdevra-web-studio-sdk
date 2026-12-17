import { OperationalError } from '@valdevra/core';

export type AdapterAvailability = 'ready' | 'blocked';

export interface FrameworkCapabilities {
  readonly ssr: boolean;
  readonly spa: boolean;
  readonly apiRoutes: boolean;
  readonly bundler: string;
  readonly targetRuntimes: readonly ('browser' | 'node' | 'edge')[];
}

export interface FrameworkDetectionInput {
  readonly files: readonly string[];
  readonly packageJson?: {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
  };
}

export interface FrameworkDetectionResult {
  readonly matched: boolean;
  readonly confidence: number;
  readonly reason: string;
}

export interface FrameworkCompatibilityReport {
  readonly adapterId: string;
  readonly compatible: boolean;
  readonly detectedVersion?: string;
  readonly issues: readonly string[];
}

export interface FrameworkBuildPlan {
  readonly adapterId: string;
  readonly outputDir: string;
  readonly buildCommand: string;
  readonly devCommand: string;
  readonly testCommand?: string;
  readonly entryPoints: readonly string[];
}

export interface FrameworkAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly availability: AdapterAvailability;
  readonly statusReason: string;
  readonly capabilities: FrameworkCapabilities;
  detect(input: FrameworkDetectionInput): FrameworkDetectionResult;
  detectVersion?(input: FrameworkDetectionInput): string | undefined;
  checkCompatibility?(input: FrameworkDetectionInput): FrameworkCompatibilityReport;
  planBuild(projectName: string): FrameworkBuildPlan;
  getStarterFiles(projectName: string): Readonly<Record<string, string>>;
}

export class FrameworkRegistry {
  private readonly adapters = new Map<string, FrameworkAdapter>();

  public register(adapter: FrameworkAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  public get(id: string): FrameworkAdapter | undefined {
    return this.adapters.get(id);
  }

  public require(id: string): FrameworkAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new OperationalError(`Framework adapter "${id}" is not registered.`, {
        code: 'FRAMEWORK_ADAPTER_NOT_FOUND',
      });
    }
    return adapter;
  }

  public list(): readonly FrameworkAdapter[] {
    return [...this.adapters.values()];
  }

  public detectAll(
    input: FrameworkDetectionInput,
  ): readonly { readonly adapter: FrameworkAdapter; readonly detection: FrameworkDetectionResult }[] {
    const matches: { readonly adapter: FrameworkAdapter; readonly detection: FrameworkDetectionResult }[] = [];
    for (const adapter of this.adapters.values()) {
      const detection = adapter.detect(input);
      if (!detection.matched) continue;
      matches.push({ adapter, detection });
    }
    matches.sort((a, b) => b.detection.confidence - a.detection.confidence);
    return matches;
  }

  public detectBest(
    input: FrameworkDetectionInput,
  ): { readonly adapter: FrameworkAdapter; readonly detection: FrameworkDetectionResult } | undefined {
    return this.detectAll(input)[0];
  }
}
