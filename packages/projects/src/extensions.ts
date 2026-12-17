import type { PermissionScope } from '@valdevra/types';

export type ExtensionKind =
  | 'ui-panel'
  | 'command'
  | 'inspector'
  | 'generator-contrib'
  | 'build-integration'
  | 'deployment-integration'
  | 'workflow-contrib'
  | 'theme';

export interface ExtensionDefinition<TContribution = unknown> {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly kind: ExtensionKind;
  readonly description?: string;
  readonly permissions?: readonly `${PermissionScope}:${string}`[];
  readonly compatibleFrameworks?: readonly string[];
  readonly contribution: TContribution;
}

export interface RegisteredExtension<TContribution = unknown> extends ExtensionDefinition<TContribution> {
  readonly enabled: boolean;
}

/**
 * Declarative Extensions extend IDE/SDK surface points without executing
 * arbitrary privileged host code like Plugins.
 */
export class ExtensionRegistry {
  private readonly extensions = new Map<string, RegisteredExtension>();

  public register<TContribution = unknown>(
    extension: ExtensionDefinition<TContribution>,
  ): void {
    this.extensions.set(extension.id, { ...extension, enabled: true });
  }

  public unregister(id: string): boolean {
    return this.extensions.delete(id);
  }

  public setEnabled(id: string, enabled: boolean): RegisteredExtension | undefined {
    const existing = this.extensions.get(id);
    if (!existing) return undefined;
    const next: RegisteredExtension = { ...existing, enabled };
    this.extensions.set(id, next);
    return next;
  }

  public get(id: string): RegisteredExtension | undefined {
    return this.extensions.get(id);
  }

  public list(kind?: ExtensionKind, options: { readonly onlyEnabled?: boolean } = {}): readonly RegisteredExtension[] {
    let all = [...this.extensions.values()];
    if (kind) {
      all = all.filter((e) => e.kind === kind);
    }
    if (options.onlyEnabled) {
      all = all.filter((e) => e.enabled);
    }
    return all;
  }
}
