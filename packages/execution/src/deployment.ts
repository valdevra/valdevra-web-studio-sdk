import type { ConfigEnvironment } from '@valdevra/types';
import { createId, createTimestamp } from '@valdevra/utilities';
import { OperationalError, normalizeError } from '@valdevra/core';
import type { AuthorizationEngine, SecurityPrincipal } from '@valdevra/security';
import type { ArtifactRegistry } from './artifacts.ts';

export interface DeploymentTarget {
  readonly id: string;
  readonly name: string;
  readonly environment: ConfigEnvironment;
  readonly provider: string;
}

export interface DeploymentProvider {
  readonly id: string;
  readonly supportsRollback: boolean;
  deploy(context: {
    readonly projectId: string;
    readonly target: DeploymentTarget;
    readonly artifactId: string;
    readonly version: string;
    readonly checksum: string;
  }): Promise<{ readonly url?: string; readonly logs?: readonly string[] }>;
  rollback?(context: {
    readonly deployment: DeploymentRecord;
    readonly reason?: string;
  }): Promise<{ readonly logs?: readonly string[] }>;
  checkHealth?(context: {
    readonly deployment: DeploymentRecord;
  }): Promise<{ readonly healthy: boolean; readonly message?: string }>;
}

export interface DeploymentHealthStatus {
  readonly deploymentId: string;
  readonly healthy: boolean;
  readonly status: 'deployed' | 'rolled-back';
  readonly checkedAt: string;
  readonly message: string;
}

export interface DeploymentRecord {
  readonly id: string;
  readonly projectId: string;
  readonly targetId: string;
  readonly environment: ConfigEnvironment;
  readonly artifactId: string;
  readonly version: string;
  readonly checksum: string;
  readonly status: 'deployed' | 'rolled-back';
  readonly deployedBy: string;
  readonly deployedAt: string;
  readonly url?: string;
  readonly rolledBackAt?: string;
  readonly rolledBackBy?: string;
  readonly rollbackReason?: string;
  readonly logs: readonly string[];
}

const MAX_DEPLOYMENT_HISTORY = 500;

export class DeploymentEngine {
  private readonly targets = new Map<string, DeploymentTarget>();
  private readonly providers = new Map<string, DeploymentProvider>();
  private readonly history: DeploymentRecord[] = [];
  private readonly authorization: AuthorizationEngine;
  private readonly artifacts: ArtifactRegistry;
  private readonly maxHistory: number;

  constructor(options: {
    readonly authorization: AuthorizationEngine;
    readonly artifacts: ArtifactRegistry;
    readonly maxHistory?: number;
  }) {
    this.authorization = options.authorization;
    this.artifacts = options.artifacts;
    this.maxHistory = options.maxHistory ?? MAX_DEPLOYMENT_HISTORY;
  }

  public registerTarget(target: DeploymentTarget): void {
    this.targets.set(target.id, target);
  }

  public listTargets(): readonly DeploymentTarget[] {
    return [...this.targets.values()];
  }

  public registerProvider(provider: DeploymentProvider): void {
    this.providers.set(provider.id, provider);
  }

  public listProviders(): readonly DeploymentProvider[] {
    return [...this.providers.values()];
  }

  public getHistory(projectId?: string): readonly DeploymentRecord[] {
    return projectId
      ? this.history.filter((d) => d.projectId === projectId)
      : [...this.history];
  }

  public async deploy(input: {
    readonly projectId: string;
    readonly targetId: string;
    readonly artifactId: string;
    readonly principal: SecurityPrincipal;
  }): Promise<DeploymentRecord> {
    const target = this.targets.get(input.targetId);
    if (!target) {
      throw new OperationalError(`Deployment target "${input.targetId}" is not registered.`, {
        code: 'DEPLOYMENT_TARGET_NOT_FOUND',
      });
    }

    // Production/staging deployments strictly require 'deployment:deploy'; previews require 'deployment:preview'.
    const requiredAction =
      target.environment === 'production' || target.environment === 'staging'
        ? 'deploy'
        : 'preview';

    this.authorization.authorizeOrThrow({
      principal: input.principal,
      scope: 'deployment',
      action: requiredAction,
      projectId: input.projectId,
      resourceId: target.id,
      metadata: { environment: target.environment },
    });

    const artifact = this.artifacts.get(input.artifactId);
    if (!artifact || artifact.projectId !== input.projectId) {
      throw new OperationalError(
        `Artifact "${input.artifactId}" was not found for project "${input.projectId}".`,
        { code: 'ARTIFACT_NOT_FOUND' },
      );
    }

    const verification = await this.artifacts.verify(artifact.id);
    if (!verification.valid) {
      throw new OperationalError(
        `Artifact "${artifact.id}" failed checksum verification prior to deploy: ${verification.reason ?? 'invalid'}.`,
        { code: 'ARTIFACT_CHECKSUM_INVALID' },
      );
    }

    const now = createTimestamp();
    const provider = this.providers.get(target.provider);
    let providerUrl: string | undefined;
    const providerLogs: string[] = [];
    if (provider) {
      const outcome = await provider.deploy({
        projectId: input.projectId,
        target,
        artifactId: artifact.id,
        version: artifact.version,
        checksum: artifact.checksum,
      });
      providerUrl = outcome.url;
      if (outcome.logs) {
        providerLogs.push(...outcome.logs);
      }
    }

    const record: DeploymentRecord = {
      id: createId('dep'),
      projectId: input.projectId,
      targetId: target.id,
      environment: target.environment,
      artifactId: artifact.id,
      version: artifact.version,
      checksum: artifact.checksum,
      status: 'deployed',
      deployedBy: input.principal.id,
      deployedAt: now,
      ...(providerUrl !== undefined ? { url: providerUrl } : {}),
      logs: [
        `[${now}] Verified artifact ${artifact.id} (${artifact.checksum}).`,
        `[${now}] Prepared ${target.environment} release on provider "${target.provider}".`,
        ...providerLogs,
        `[${now}] Deployment active (${artifact.version})${providerUrl ? ` at ${providerUrl}` : ''}.`,
      ],
    };
    this.history.push(record);
    if (this.history.length > this.maxHistory) {
      this.history.splice(0, this.history.length - this.maxHistory);
    }
    return record;
  }

  public async rollback(input: {
    readonly deploymentId: string;
    readonly principal: SecurityPrincipal;
    readonly reason?: string;
  }): Promise<DeploymentRecord> {
    const idx = this.history.findIndex((d) => d.id === input.deploymentId);
    if (idx === -1) {
      throw new OperationalError(`Deployment "${input.deploymentId}" was not found.`, {
        code: 'DEPLOYMENT_NOT_FOUND',
      });
    }
    const existing = this.history[idx]!;
    const requiredAction =
      existing.environment === 'production' || existing.environment === 'staging'
        ? 'deploy'
        : 'preview';

    this.authorization.authorizeOrThrow({
      principal: input.principal,
      scope: 'deployment',
      action: requiredAction,
      projectId: existing.projectId,
      resourceId: existing.targetId,
      metadata: { operation: 'rollback', deploymentId: existing.id },
    });

    if (existing.status === 'rolled-back') {
      throw new OperationalError(`Deployment "${existing.id}" has already been rolled back.`, {
        code: 'DEPLOYMENT_ALREADY_ROLLED_BACK',
        metadata: { deploymentId: existing.id },
      });
    }

    const target = this.targets.get(existing.targetId);
    const provider = target ? this.providers.get(target.provider) : undefined;
    const providerRollbackLogs: string[] = [];
    if (provider) {
      if (!provider.supportsRollback) {
        throw new OperationalError(
          `Deployment provider "${provider.id}" does not support rollback.`,
          { code: 'ROLLBACK_UNSUPPORTED', metadata: { providerId: provider.id, deploymentId: existing.id } },
        );
      }
      if (provider.rollback) {
        const result = await provider.rollback({
          deployment: existing,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        });
        if (result.logs) {
          providerRollbackLogs.push(...result.logs);
        }
      }
    }

    const now = createTimestamp();
    const updated: DeploymentRecord = {
      ...existing,
      status: 'rolled-back',
      rolledBackAt: now,
      rolledBackBy: input.principal.id,
      ...(input.reason !== undefined ? { rollbackReason: input.reason } : {}),
      logs: [
        ...existing.logs,
        ...providerRollbackLogs,
        `[${now}] Rollback initiated by ${input.principal.id}${input.reason ? `: ${input.reason}` : '.'}`,
      ],
    };
    const currentIdx = this.history.findIndex((d) => d.id === existing.id);
    if (currentIdx !== -1) {
      this.history[currentIdx] = updated;
    }
    return updated;
  }

  public checkHealth(deploymentId: string): DeploymentHealthStatus {
    const found = this.history.find((d) => d.id === deploymentId);
    if (!found) {
      throw new OperationalError(`Deployment "${deploymentId}" was not found.`, {
        code: 'DEPLOYMENT_NOT_FOUND',
      });
    }
    return {
      deploymentId,
      healthy: found.status === 'deployed',
      status: found.status,
      checkedAt: createTimestamp(),
      message:
        found.status === 'deployed'
          ? `Active release ${found.version} (${found.checksum}) is healthy.`
          : `Release ${found.version} was rolled back.`,
    };
  }

  public async checkHealthAsync(deploymentId: string): Promise<DeploymentHealthStatus> {
    const found = this.history.find((d) => d.id === deploymentId);
    if (!found) {
      throw new OperationalError(`Deployment "${deploymentId}" was not found.`, {
        code: 'DEPLOYMENT_NOT_FOUND',
      });
    }
    if (found.status === 'deployed') {
      const target = this.targets.get(found.targetId);
      const provider = target ? this.providers.get(target.provider) : undefined;
      if (provider?.checkHealth) {
        try {
          const probe = await provider.checkHealth({ deployment: found });
          return {
            deploymentId,
            healthy: probe.healthy,
            status: found.status,
            checkedAt: createTimestamp(),
            message:
              probe.message ??
              (probe.healthy
                ? `Active release ${found.version} (${found.checksum}) is healthy.`
                : `Active release ${found.version} (${found.checksum}) reported unhealthy.`),
          };
        } catch (error) {
          const normalized = normalizeError(error, 'DEPLOYMENT_HEALTH_CHECK_FAILED');
          return {
            deploymentId,
            healthy: false,
            status: found.status,
            checkedAt: createTimestamp(),
            message: normalized.message,
          };
        }
      }
    }
    return this.checkHealth(deploymentId);
  }
}
