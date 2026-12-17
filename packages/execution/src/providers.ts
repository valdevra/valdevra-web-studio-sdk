/**
 * External execution provider contracts separating browser-only SDK execution
 * from remote, containerized, cloud, and authorized local-bridge execution hosts.
 */

import { OperationalError } from '@valdevra/core';
import type { CancellationToken } from '@valdevra/utilities';
import type { RuntimeProcessStartRequest, RuntimeProviderHandle } from './runtime.ts';

export type ExecutionLocality =
  | 'browser'
  | 'remote'
  | 'container'
  | 'cloud'
  | 'local-bridge';

export interface ExternalExecutionCapabilities {
  readonly commands: boolean;
  readonly longRunningProcesses: boolean;
  readonly filesystemAccess: boolean;
  readonly networkAccess: boolean;
  readonly streamingLogs: boolean;
  readonly cancellation: boolean;
  readonly osIsolation: boolean;
  readonly supportedLanguages?: readonly string[];
  readonly supportedToolchains?: readonly string[];
}

export interface ExternalExecutionDiscovery {
  readonly available: boolean;
  readonly locality: ExecutionLocality;
  readonly version?: string;
  readonly detectedRuntimes: Readonly<Record<string, string>>;
  readonly notes?: readonly string[];
}

export interface ExternalExecutionHealth {
  readonly healthy: boolean;
  readonly latencyMs?: number;
  readonly message?: string;
}

export interface ExternalCommandRequest {
  readonly projectId: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly token?: CancellationToken;
  readonly onStdout?: (chunk: string) => void;
  readonly onStderr?: (chunk: string) => void;
}

export interface ExternalCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly cancelled?: boolean;
}

export interface ExternalExecutionProvider {
  readonly id: string;
  readonly displayName: string;
  readonly locality: ExecutionLocality;
  readonly capabilities: ExternalExecutionCapabilities;
  discover(): Promise<ExternalExecutionDiscovery>;
  healthCheck(): Promise<ExternalExecutionHealth>;
  executeCommand(request: ExternalCommandRequest): Promise<ExternalCommandResult>;
  startProcess?(
    request: RuntimeProcessStartRequest & {
      readonly id: string;
      readonly log: (line: string) => void;
    },
  ): Promise<RuntimeProviderHandle>;
  dispose?(): Promise<void> | void;
}

export class ExecutionProviderRegistry {
  private readonly providers = new Map<string, ExternalExecutionProvider>();

  public register(provider: ExternalExecutionProvider): void {
    this.providers.set(provider.id, provider);
  }

  public unregister(id: string): boolean {
    return this.providers.delete(id);
  }

  public get(id: string): ExternalExecutionProvider | undefined {
    return this.providers.get(id);
  }

  public require(id: string): ExternalExecutionProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new OperationalError(`External execution provider "${id}" is not registered.`, {
        code: 'EXECUTION_PROVIDER_NOT_FOUND',
        metadata: { providerId: id },
      });
    }
    return provider;
  }

  public list(filter?: { readonly locality?: ExecutionLocality }): readonly ExternalExecutionProvider[] {
    const all = [...this.providers.values()];
    if (!filter?.locality) return all;
    return all.filter((provider) => provider.locality === filter.locality);
  }

  public async disposeAll(): Promise<void> {
    const errors: unknown[] = [];
    for (const provider of this.providers.values()) {
      if (!provider.dispose) continue;
      try {
        await provider.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    this.providers.clear();
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(
        errors,
        `ExecutionProviderRegistry encountered ${errors.length} errors during disposal.`,
      );
    }
  }
}
