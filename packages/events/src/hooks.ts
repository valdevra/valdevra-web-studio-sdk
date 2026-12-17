import type { Logger, PermissionScope } from '@valdevra/types';
import {
  createId,
  measureExecution,
  withTimeout,
  type CancellationToken,
} from '@valdevra/utilities';
import { ValdevraError, normalizeError } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';

export type HookCategory = 'sdk' | 'project' | 'capability' | 'plugin' | 'custom';

export const STANDARD_HOOK_POINTS = Object.freeze({
  SDK: {
    BEFORE_INIT: 'sdk:beforeInit',
    AFTER_INIT: 'sdk:afterInit',
    BEFORE_START: 'sdk:beforeStart',
    AFTER_START: 'sdk:afterStart',
    BEFORE_STOP: 'sdk:beforeStop',
    AFTER_STOP: 'sdk:afterStop',
  },
  PROJECT: {
    BEFORE_CREATE: 'project:beforeCreate',
    AFTER_CREATE: 'project:afterCreate',
    BEFORE_UPDATE: 'project:beforeUpdate',
    AFTER_UPDATE: 'project:afterUpdate',
    BEFORE_DELETE: 'project:beforeDelete',
    AFTER_DELETE: 'project:afterDelete',
    INITIALIZE: 'project:initialize',
  },
  CAPABILITY: {
    BEFORE_INSTALL: 'capability:beforeInstall',
    AFTER_INSTALL: 'capability:afterInstall',
    BEFORE_ACTIVATE: 'capability:beforeActivate',
    AFTER_ACTIVATE: 'capability:afterActivate',
  },
  PLUGIN: {
    BEFORE_INSTALL: 'plugin:beforeInstall',
    BEFORE_EXECUTE: 'plugin:beforeExecute',
    AFTER_EXECUTE: 'plugin:afterExecute',
    BEFORE_REMOVE: 'plugin:beforeRemove',
  },
} as const);

export interface HookPermissionRequirement {
  readonly scope: PermissionScope;
  readonly action: string;
}

export interface HookRegistration<TContext = unknown, TResult = unknown> {
  readonly id?: string;
  readonly point: string;
  readonly category: HookCategory;
  readonly priority?: number;
  readonly timeoutMs?: number;
  readonly requiredPermission?: HookPermissionRequirement;
  readonly handler: (context: TContext) => TResult | Promise<TResult>;
}

export interface HookExecutionOptions {
  readonly principal?: SecurityPrincipal;
  readonly projectId?: string;
  readonly resourceId?: string;
  readonly token?: CancellationToken;
  readonly stopOnError?: boolean;
}

export interface HookOutcome<TResult = unknown> {
  readonly hookId: string;
  readonly category: HookCategory;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly result?: TResult;
  readonly error?: ReturnType<ValdevraError['toJSON']>;
}

export interface HookRunReport<TResult = unknown> {
  readonly point: string;
  readonly executedCount: number;
  readonly durationMs: number;
  readonly outcomes: readonly HookOutcome<TResult>[];
}

interface StoredHook {
  readonly id: string;
  readonly point: string;
  readonly category: HookCategory;
  readonly priority: number;
  readonly sequence: number;
  readonly timeoutMs: number | undefined;
  readonly requiredPermission: HookPermissionRequirement | undefined;
  readonly handler: (context: unknown) => unknown | Promise<unknown>;
}

export class HookExecutionError extends ValdevraError {
  constructor(message: string, metadata?: Readonly<Record<string, unknown>>) {
    super(message, {
      code: 'HOOK_EXECUTION_FAILED',
      category: 'operational',
      severity: 'medium',
      retryable: false,
      ...(metadata !== undefined ? { metadata } : {}),
    });
  }
}

export class HookManager {
  private readonly hooks = new Map<string, StoredHook>();
  private readonly authorization: AuthorizationEngine | undefined;
  private readonly logger: Logger | undefined;
  private sequenceCounter = 0;

  constructor(
    options: {
      readonly authorization?: AuthorizationEngine;
      readonly logger?: Logger;
    } = {},
  ) {
    this.authorization = options.authorization;
    this.logger = options.logger;
  }

  public register<TContext = unknown, TResult = unknown>(
    registration: HookRegistration<TContext, TResult>,
  ): () => void {
    const id = registration.id ?? createId('hook');
    const stored: StoredHook = {
      id,
      point: registration.point,
      category: registration.category,
      priority: registration.priority ?? 0,
      sequence: this.sequenceCounter++,
      timeoutMs: registration.timeoutMs,
      requiredPermission: registration.requiredPermission,
      handler: registration.handler as (context: unknown) => unknown | Promise<unknown>,
    };
    this.hooks.set(id, stored);
    return () => {
      this.hooks.delete(id);
    };
  }

  public listHooks(point?: string): readonly Omit<StoredHook, 'handler'>[] {
    const items = [...this.hooks.values()]
      .filter((hook) => (point ? hook.point === point : true))
      .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.sequence - b.sequence));
    return items.map(({ handler: _handler, ...rest }) => rest);
  }

  public async execute<TContext = unknown, TResult = unknown>(
    point: string,
    context: TContext,
    options: HookExecutionOptions = {},
  ): Promise<HookRunReport<TResult>> {
    const ordered = [...this.hooks.values()]
      .filter((hook) => hook.point === point)
      .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.sequence - b.sequence));

    const outcomes: HookOutcome<TResult>[] = [];
    const { durationMs } = await measureExecution(async () => {
      for (const hook of ordered) {
        options.token?.throwIfCancelled();

        if (hook.requiredPermission) {
          if (!this.authorization) {
            throw new AuthorizationError(
              `Hook "${hook.id}" requires permission "${hook.requiredPermission.scope}:${hook.requiredPermission.action}" but no AuthorizationEngine is configured.`,
              { hookId: hook.id, point },
            );
          }
          if (!options.principal) {
            throw new AuthorizationError(
              `Hook "${hook.id}" requires a SecurityPrincipal to verify "${hook.requiredPermission.scope}:${hook.requiredPermission.action}".`,
              { hookId: hook.id, point },
            );
          }
          this.authorization.authorizeOrThrow({
            principal: options.principal,
            scope: hook.requiredPermission.scope,
            action: hook.requiredPermission.action,
            ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
            ...(options.resourceId !== undefined ? { resourceId: options.resourceId } : {}),
          });
        }

        const stepMeasure = await measureExecution(async () => {
          try {
            const promise = Promise.resolve(hook.handler(context));
            const value =
              hook.timeoutMs !== undefined
                ? await withTimeout(promise, hook.timeoutMs, `Hook "${hook.id}"`)
                : await promise;
            return { ok: true as const, value: value as TResult };
          } catch (error) {
            return { ok: false as const, error: normalizeError(error, 'HOOK_FAILED') };
          }
        });

        if (stepMeasure.result.ok) {
          outcomes.push({
            hookId: hook.id,
            category: hook.category,
            ok: true,
            durationMs: stepMeasure.durationMs,
            result: stepMeasure.result.value,
          });
        } else {
          const normalized = stepMeasure.result.error;
          this.logger?.error(`Hook "${hook.id}" failed at point "${point}".`, normalized);
          outcomes.push({
            hookId: hook.id,
            category: hook.category,
            ok: false,
            durationMs: stepMeasure.durationMs,
            error: normalized.toJSON(),
          });
          if (options.stopOnError) {
            throw new HookExecutionError(
              `Hook "${hook.id}" aborted execution of "${point}": ${normalized.message}`,
              { hookId: hook.id, point, causeCode: normalized.code },
            );
          }
        }
      }
    });

    return {
      point,
      executedCount: outcomes.length,
      durationMs,
      outcomes,
    };
  }
}
