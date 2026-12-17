import { IntegrationError } from '@valdevra/core';
import type {
  FrameworkAdapter,
  FrameworkBuildPlan,
  FrameworkCompatibilityReport,
  FrameworkDetectionInput,
  FrameworkDetectionResult,
} from './contracts.ts';

export class ValdevraFrameworkUnavailableError extends IntegrationError {
  constructor(operation: string) {
    super(
      `Valdevra.js framework adapter cannot execute "${operation}": no Valdevra.js source repository or API specification is present in the workspace.`,
      {
        code: 'VALDEVRA_FRAMEWORK_SOURCE_MISSING',
        severity: 'high',
        retryable: false,
        metadata: {
          blocker: 'external_valdevra_js_repo_missing',
          operation,
        },
      },
    );
  }
}

export const VALDEVRA_ADAPTER_POLICY = Object.freeze({
  id: 'valdevra-js',
  status: 'blocked' as const,
  blocker:
    'Valdevra.js repository is not attached to the workspace. No Valdevra.js APIs, conventions, or compiler hooks are assumed.',
  requiredArtifacts: [
    'Valdevra.js runtime package & public exports',
    'App/Route manifest schema',
    'Build & dev-server lifecycle contract',
  ],
});

/**
 * Explicit integration boundary for the future Valdevra.js framework.
 * Fails loudly and honestly rather than inventing unverified Valdevra.js APIs.
 */
export class ValdevraFrameworkAdapter implements FrameworkAdapter {
  public readonly id = 'valdevra-js';
  public readonly displayName = 'Valdevra.js (Blocked — Source Pending)';
  public readonly availability = 'blocked' as const;
  public readonly statusReason = VALDEVRA_ADAPTER_POLICY.blocker;
  public readonly capabilities = {
    ssr: false,
    spa: false,
    apiRoutes: false,
    bundler: 'unassigned',
    targetRuntimes: [] as const,
  };

  public detect(_input: FrameworkDetectionInput): FrameworkDetectionResult {
    return {
      matched: false,
      confidence: 0,
      reason: 'Blocked: Valdevra.js source specification not connected.',
    };
  }

  public detectVersion(_input: FrameworkDetectionInput): string | undefined {
    return undefined;
  }

  public checkCompatibility(_input: FrameworkDetectionInput): FrameworkCompatibilityReport {
    return {
      adapterId: this.id,
      compatible: false,
      issues: [VALDEVRA_ADAPTER_POLICY.blocker],
    };
  }

  public planBuild(_projectName: string): FrameworkBuildPlan {
    throw new ValdevraFrameworkUnavailableError('planBuild');
  }

  public getStarterFiles(_projectName: string): Readonly<Record<string, string>> {
    throw new ValdevraFrameworkUnavailableError('getStarterFiles');
  }
}
