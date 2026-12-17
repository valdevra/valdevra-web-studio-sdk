/**
 * Compiler, bundler, and build toolchain adapter contracts.
 */

import { OperationalError } from '@valdevra/core';

export type DiagnosticSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface CompilerDiagnostic {
  readonly severity: DiagnosticSeverity;
  readonly message: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
  readonly code?: string;
  readonly source?: string;
}

export interface ToolchainCapabilities {
  readonly detect: boolean;
  readonly check: boolean;
  readonly build: boolean;
  readonly test: boolean;
  readonly format: boolean;
  readonly lint: boolean;
  readonly runsInBrowser: boolean;
  readonly requiresExternalExecution: boolean;
}

export interface ToolchainBuildPlan {
  readonly toolchainId: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly outputDir?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface ToolchainAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly languageIds: readonly string[];
  readonly capabilities: ToolchainCapabilities;
  detect(files: readonly string[]): boolean;
  planBuild?(projectRoot: string): ToolchainBuildPlan;
  planTest?(projectRoot: string): ToolchainBuildPlan;
  parseDiagnostics?(output: string): readonly CompilerDiagnostic[];
}

export class ToolchainRegistry {
  private readonly adapters = new Map<string, ToolchainAdapter>();

  public register(adapter: ToolchainAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  public unregister(id: string): boolean {
    return this.adapters.delete(id);
  }

  public get(id: string): ToolchainAdapter | undefined {
    return this.adapters.get(id);
  }

  public require(id: string): ToolchainAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new OperationalError(`Toolchain adapter "${id}" is not registered.`, {
        code: 'TOOLCHAIN_ADAPTER_NOT_FOUND',
        metadata: { toolchainId: id },
      });
    }
    return adapter;
  }

  public list(filter?: { readonly languageId?: string }): readonly ToolchainAdapter[] {
    const all = [...this.adapters.values()];
    if (!filter?.languageId) return all;
    return all.filter((adapter) => adapter.languageIds.includes(filter.languageId!));
  }
}
