import type { ConfigEnvironment } from '@valdevra/types';
import { createTimestamp, isForbiddenKey, redactObject } from '@valdevra/utilities';
import { OperationalError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';

export interface EnvironmentRecord {
  readonly name: ConfigEnvironment;
  readonly projectId: string;
  readonly variables: Readonly<Record<string, string>>;
  readonly protected: boolean;
  readonly updatedAt: string;
}

export interface EnvironmentValidationResult {
  readonly projectId: string;
  readonly environment: ConfigEnvironment;
  readonly valid: boolean;
  readonly missingKeys: readonly string[];
}

export class EnvironmentManager {
  private readonly environments = new Map<string, EnvironmentRecord>();
  private readonly authorization: AuthorizationEngine | undefined;

  constructor(options: { readonly authorization?: AuthorizationEngine } = {}) {
    this.authorization = options.authorization;
  }

  public define(
    projectId: string,
    name: ConfigEnvironment,
    variables: Readonly<Record<string, string>>,
    principal?: SecurityPrincipal,
  ): EnvironmentRecord {
    if ((name === 'production' || name === 'staging') && this.authorization) {
      if (!principal) {
        throw new AuthorizationError(
          `Defining protected "${name}" environment requires a SecurityPrincipal when AuthorizationEngine is active.`,
          { projectId, resourceId: `env:${name}` },
        );
      }
      this.authorization.authorizeOrThrow({
        principal,
        scope: 'deployment',
        action: 'deploy',
        projectId,
        resourceId: `env:${name}`,
      });
    }

    const cleanVars: Record<string, string> = {};
    for (const [key, value] of Object.entries(variables)) {
      if (!isForbiddenKey(key)) {
        cleanVars[key] = value;
      }
    }

    const record: EnvironmentRecord = {
      name,
      projectId,
      variables: Object.freeze(cleanVars),
      protected: name === 'production' || name === 'staging',
      updatedAt: createTimestamp(),
    };
    this.environments.set(this.keyFor(projectId, name), record);
    return record;
  }

  public get(projectId: string, name: ConfigEnvironment): EnvironmentRecord | undefined {
    return this.environments.get(this.keyFor(projectId, name));
  }

  public list(projectId: string): readonly EnvironmentRecord[] {
    return [...this.environments.values()].filter((e) => e.projectId === projectId);
  }

  public validate(
    projectId: string,
    name: ConfigEnvironment,
    requiredVariables: readonly string[],
  ): EnvironmentValidationResult {
    const env = this.environments.get(this.keyFor(projectId, name));
    if (!env) {
      return {
        projectId,
        environment: name,
        valid: false,
        missingKeys: [...requiredVariables],
      };
    }
    const missingKeys = requiredVariables.filter((k) => {
      if (isForbiddenKey(k) || !Object.prototype.hasOwnProperty.call(env.variables, k)) {
        return true;
      }
      const value = env.variables[k];
      return value === undefined || value === '';
    });
    return {
      projectId,
      environment: name,
      valid: missingKeys.length === 0,
      missingKeys,
    };
  }

  public exportSafe(projectId: string, name: ConfigEnvironment): Readonly<Record<string, unknown>> {
    const env = this.environments.get(this.keyFor(projectId, name));
    if (!env) {
      throw new OperationalError(`Environment "${name}" not defined for project "${projectId}".`, {
        code: 'ENVIRONMENT_NOT_FOUND',
      });
    }
    return redactObject(env.variables);
  }

  private keyFor(projectId: string, name: ConfigEnvironment): string {
    return JSON.stringify([projectId, name]);
  }
}
