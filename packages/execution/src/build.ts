import {
  createTimestamp,
  measureExecution,
  safeJsonStringify,
  type CancellationToken,
} from '@valdevra/utilities';
import { OperationalError, normalizeError } from '@valdevra/core';
import type { ProjectManager } from '@valdevra/projects';
import type { SecurityPrincipal } from '@valdevra/security';
import { computeChecksum, type ArtifactRecord, type ArtifactRegistry } from './artifacts.ts';

export interface BuildDiagnostic {
  readonly severity: 'info' | 'warning' | 'error';
  readonly message: string;
  readonly file?: string;
  readonly line?: number;
}

export interface BuildPipelineStep {
  readonly name: string;
  run(context: {
    readonly projectId: string;
    readonly files: readonly string[];
    readonly log: (line: string) => void;
    readonly addDiagnostic?: (diagnostic: BuildDiagnostic) => void;
    readonly token?: CancellationToken;
  }): Promise<void> | void;
}

export interface BuildStepReport {
  readonly name: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly error?: ReturnType<OperationalError['toJSON']>;
}

export interface BuildReport {
  readonly ok: boolean;
  readonly cancelled: boolean;
  readonly projectId: string;
  readonly version: string;
  readonly cacheHit: boolean;
  readonly cacheKey: string;
  readonly durationMs: number;
  readonly builtAt: string;
  readonly logs: readonly string[];
  readonly diagnostics: readonly BuildDiagnostic[];
  readonly steps: readonly BuildStepReport[];
  readonly artifact?: ArtifactRecord;
}

const textEncoder = new TextEncoder();
const DEFAULT_MAX_BUILD_CACHE = 200;

export class BuildEngine {
  private readonly steps: BuildPipelineStep[] = [];
  private readonly artifacts: ArtifactRegistry;
  private readonly buildCache = new Map<string, ArtifactRecord>();
  private readonly maxCacheEntries: number;

  constructor(
    artifacts: ArtifactRegistry,
    initialSteps: readonly BuildPipelineStep[] = [],
    options: { readonly maxCacheEntries?: number } = {},
  ) {
    this.artifacts = artifacts;
    this.steps.push(...initialSteps);
    this.maxCacheEntries = Math.max(1, options.maxCacheEntries ?? DEFAULT_MAX_BUILD_CACHE);
  }

  public addStep(step: BuildPipelineStep): void {
    this.steps.push(step);
  }

  public clearCache(): void {
    this.buildCache.clear();
  }

  public async buildProject(
    projectManager: ProjectManager,
    projectId: string,
    options: {
      readonly releaseVersion?: string;
      readonly useCache?: boolean;
      readonly token?: CancellationToken;
      readonly principal?: SecurityPrincipal;
    } = {},
  ): Promise<BuildReport> {
    const authOpts = options.principal ? { principal: options.principal } : {};
    const project = projectManager.get(projectId, authOpts);
    if (!project) {
      throw new OperationalError(`Cannot build missing project "${projectId}".`, {
        code: 'PROJECT_NOT_FOUND',
      });
    }

    const fs = projectManager.getFilesystem(projectId);
    const snapshot = await fs.snapshotFiles(authOpts);
    const files = Object.keys(snapshot).sort();
    const version = options.releaseVersion ?? project.version;
    const logs: string[] = [];
    const diagnostics: BuildDiagnostic[] = [];
    const log = (line: string): void => {
      logs.push(`[${createTimestamp()}] ${line}`);
    };
    const addDiagnostic = (diagnostic: BuildDiagnostic): void => {
      diagnostics.push(diagnostic);
    };

    const fingerprintInput = safeJsonStringify({
      projectId,
      version,
      steps: this.steps.map((s) => s.name),
      snapshot,
    });
    const cacheKey = computeChecksum(
      textEncoder.encode(fingerprintInput.ok ? fingerprintInput.value : projectId),
    );

    if (options.token?.isCancelled) {
      const reason = options.token.reason ?? 'Build cancelled before execution.';
      log(`Build cancelled: ${reason}`);
      diagnostics.push({ severity: 'warning', message: reason });
      return {
        ok: false,
        cancelled: true,
        projectId,
        version,
        cacheHit: false,
        cacheKey,
        durationMs: 0,
        builtAt: createTimestamp(),
        logs,
        diagnostics,
        steps: [],
      };
    }

    if (options.useCache) {
      const cached = this.buildCache.get(cacheKey);
      if (cached && this.artifacts.get(cached.id)) {
        log(`Cache hit (${cacheKey}) returning artifact ${cached.id}.`);
        return {
          ok: true,
          cancelled: false,
          projectId,
          version,
          cacheHit: true,
          cacheKey,
          durationMs: 0,
          builtAt: createTimestamp(),
          logs,
          diagnostics,
          steps: this.steps.map((s) => ({ name: s.name, ok: true, durationMs: 0 })),
          artifact: cached,
        };
      }
    }

    log(`Starting build for "${project.name}" (${version}) across ${files.length} file(s).`);
    const stepReports: BuildStepReport[] = [];
    let allOk = true;
    let cancelled = false;

    const total = await measureExecution(async () => {
      for (const step of this.steps) {
        if (options.token?.isCancelled) {
          allOk = false;
          cancelled = true;
          const reason = options.token.reason ?? 'Build cancelled';
          log(`Build cancelled before step "${step.name}": ${reason}`);
          diagnostics.push({ severity: 'warning', message: reason });
          break;
        }
        log(`Running build step: ${step.name}`);
        const stepRun = await measureExecution(async () => {
          try {
            await step.run({
              projectId,
              files,
              log,
              addDiagnostic,
              ...(options.token ? { token: options.token } : {}),
            });
            return { ok: true as const };
          } catch (error) {
            return { ok: false as const, error: normalizeError(error, 'BUILD_STEP_FAILED') };
          }
        });

        if (stepRun.result.ok) {
          stepReports.push({ name: step.name, ok: true, durationMs: stepRun.durationMs });
        } else {
          allOk = false;
          if (options.token?.isCancelled) {
            cancelled = true;
          }
          log(`Build step "${step.name}" failed: ${stepRun.result.error.message}`);
          diagnostics.push({ severity: 'error', message: stepRun.result.error.message });
          stepReports.push({
            name: step.name,
            ok: false,
            durationMs: stepRun.durationMs,
            error: stepRun.result.error.toJSON(),
          });
          break;
        }
      }
    });

    if (!allOk) {
      return {
        ok: false,
        cancelled,
        projectId,
        version,
        cacheHit: false,
        cacheKey,
        durationMs: total.durationMs,
        builtAt: createTimestamp(),
        logs,
        diagnostics,
        steps: stepReports,
      };
    }

    const manifest = safeJsonStringify({
      projectId,
      name: project.name,
      framework: project.framework,
      version,
      files,
      cacheKey,
      builtAt: createTimestamp(),
    });
    const artifact = await this.artifacts.publish({
      projectId,
      version,
      kind: 'bundle',
      content: manifest.ok ? manifest.value : '{}',
      fileName: `build-${version}.json`,
    });
    this.buildCache.delete(cacheKey);
    this.buildCache.set(cacheKey, artifact);
    while (this.buildCache.size > this.maxCacheEntries) {
      const oldest = this.buildCache.keys().next();
      if (oldest.done) break;
      this.buildCache.delete(oldest.value);
    }
    log(`Published build artifact ${artifact.id} (${artifact.checksum}).`);

    return {
      ok: true,
      cancelled: false,
      projectId,
      version,
      cacheHit: false,
      cacheKey,
      durationMs: total.durationMs,
      builtAt: createTimestamp(),
      logs,
      diagnostics,
      steps: stepReports,
      artifact,
    };
  }
}
