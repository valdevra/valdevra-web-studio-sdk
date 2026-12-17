import type { PermissionScope } from '@valdevra/types';
import { createId, isForbiddenKey } from '@valdevra/utilities';
import { ValidationError, ValdevraError, normalizeError, redactSensitiveData } from '@valdevra/core';
import {
  AuthorizationError,
  type AuthorizationEngine,
  type SecurityPrincipal,
} from '@valdevra/security';
import { AuthenticationError, type SessionManager } from '@valdevra/authentication';

export type ApiHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequest<
  TBody = unknown,
  TParams extends Readonly<Record<string, string>> = Readonly<Record<string, string>>,
  TQuery extends Readonly<Record<string, string>> = Readonly<Record<string, string>>,
> {
  readonly requestId: string;
  readonly method: ApiHttpMethod;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly params: TParams;
  readonly query: TQuery;
  readonly body: TBody;
  readonly principal?: SecurityPrincipal;
}

export interface ApiResponse<TData = unknown> {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: TData;
}

export interface ApiRateLimitPolicy {
  readonly maxRequests: number;
  readonly windowMs: number;
}

export interface ApiPermissionGuard {
  readonly scope: PermissionScope;
  readonly action: string;
  readonly projectIdParam?: string;
  readonly resourceIdParam?: string;
}

export type ApiMiddleware = (
  req: ApiRequest,
  next: () => Promise<ApiResponse>,
) => Promise<ApiResponse>;

export interface ApiEndpointDefinition<TBody = unknown, TResult = unknown> {
  readonly id: string;
  readonly method: ApiHttpMethod;
  readonly path: string;
  readonly summary?: string;
  readonly requireAuth?: boolean;
  readonly permission?: ApiPermissionGuard;
  readonly rateLimit?: ApiRateLimitPolicy;
  readonly validateBody?: (body: unknown) => TBody;
  readonly handler: (
    req: ApiRequest<TBody>,
  ) => Promise<ApiResponse<TResult> | TResult> | ApiResponse<TResult> | TResult;
}

export interface ApiErrorPayload {
  readonly ok: false;
  readonly requestId: string;
  readonly error: ReturnType<ValdevraError['toJSON']>;
}

export class RateLimitExceededError extends ValdevraError {
  constructor(path: string, limit: ApiRateLimitPolicy) {
    super(`Rate limit exceeded for "${path}" (${limit.maxRequests} per ${limit.windowMs}ms).`, {
      code: 'RATE_LIMIT_EXCEEDED',
      category: 'operational',
      severity: 'medium',
      retryable: true,
      metadata: { path, maxRequests: limit.maxRequests, windowMs: limit.windowMs },
    });
  }
}

export function extractPathParams(
  pattern: string,
  actualPath: string,
): Record<string, string> | undefined {
  const cleanPattern = pattern.replace(/\/+$/, '') || '/';
  const cleanActual = actualPath.replace(/\/+$/, '') || '/';
  const patParts = cleanPattern.split('/');
  const actParts = cleanActual.split('/');
  if (patParts.length !== actParts.length) return undefined;

  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i++) {
    const p = patParts[i]!;
    const a = actParts[i]!;
    if (p.startsWith(':')) {
      const paramName = p.slice(1);
      if (isForbiddenKey(paramName)) continue;
      try {
        params[paramName] = decodeURIComponent(a);
      } catch {
        throw new ValidationError(`Malformed percent-encoded path parameter "${paramName}".`, {
          code: 'INVALID_PATH_PARAM',
          metadata: { param: paramName },
        });
      }
    } else if (p !== a) {
      return undefined;
    }
  }
  return params;
}

function mapErrorStatus(err: ValdevraError): number {
  if (err instanceof AuthenticationError) return 401;
  if (err instanceof AuthorizationError) return 403;
  if (err instanceof ValidationError) return 400;
  if (err instanceof RateLimitExceededError) return 429;
  if (err.code === 'ENDPOINT_NOT_FOUND') return 404;
  return 500;
}

interface RateWindowBucket {
  hits: number[];
  expiresAt: number;
}

export class ApiRouter {
  private readonly endpoints: ApiEndpointDefinition<unknown, unknown>[] = [];
  private readonly middlewares: ApiMiddleware[] = [];
  private readonly rateWindows = new Map<string, RateWindowBucket>();
  private readonly maxRateLimitBuckets: number;
  private readonly authorization: AuthorizationEngine | undefined;
  private readonly sessions: SessionManager | undefined;

  constructor(options: {
    readonly authorization?: AuthorizationEngine;
    readonly sessions?: SessionManager;
    readonly maxRateLimitBuckets?: number;
  } = {}) {
    this.authorization = options.authorization;
    this.sessions = options.sessions;
    this.maxRateLimitBuckets = Math.max(50, options.maxRateLimitBuckets ?? 5000);
  }

  public use(middleware: ApiMiddleware): void {
    this.middlewares.push(middleware);
  }

  public register<TBody = unknown, TResult = unknown>(
    endpoint: ApiEndpointDefinition<TBody, TResult>,
  ): void {
    this.endpoints.push(endpoint as ApiEndpointDefinition<unknown, unknown>);
  }

  public listEndpoints(): readonly Omit<ApiEndpointDefinition, 'handler' | 'validateBody'>[] {
    return this.endpoints.map(({ handler: _h, validateBody: _v, ...rest }) => rest);
  }

  public async dispatch(input: {
    readonly method: ApiHttpMethod;
    readonly path: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly query?: Readonly<Record<string, string>>;
    readonly body?: unknown;
    readonly principal?: SecurityPrincipal;
  }): Promise<ApiResponse> {
    const requestId = createId('req');
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.headers ?? {})) {
      const lower = k.toLowerCase();
      if (isForbiddenKey(lower)) continue;
      headers[lower] = v;
    }

    try {
      let matchedEndpoint: ApiEndpointDefinition<unknown, unknown> | undefined;
      let matchedParams: Record<string, string> = {};

      for (const ep of this.endpoints) {
        if (ep.method !== input.method) continue;
        const params = extractPathParams(ep.path, input.path);
        if (params) {
          matchedEndpoint = ep;
          matchedParams = params;
          break;
        }
      }

      if (!matchedEndpoint) {
        throw new ValdevraError(`No route matched ${input.method} "${input.path}".`, {
          code: 'ENDPOINT_NOT_FOUND',
          category: 'operational',
          severity: 'low',
          retryable: false,
        });
      }

      let resolvedPrincipal = input.principal;
      if (!resolvedPrincipal && this.sessions && headers['authorization']) {
        const authHeader = headers['authorization'].trim();
        const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
        if (!bearerMatch || !bearerMatch[1]) {
          throw new AuthenticationError(
            'Authorization header must use the Bearer scheme.',
            'INVALID_AUTH_SCHEME',
          );
        }
        const token = bearerMatch[1].trim();
        resolvedPrincipal = this.sessions.resolvePrincipal(token);
      }

      if ((matchedEndpoint.requireAuth || matchedEndpoint.permission) && !resolvedPrincipal) {
        throw new AuthenticationError(
          `Endpoint "${matchedEndpoint.method} ${matchedEndpoint.path}" requires an authenticated session or principal.`,
          'AUTHENTICATION_REQUIRED',
        );
      }

      if (matchedEndpoint.rateLimit) {
        const bucketKey = `${matchedEndpoint.id}:${resolvedPrincipal?.id ?? 'anonymous'}`;
        const now = Date.now();
        const cutoff = now - matchedEndpoint.rateLimit.windowMs;
        if (!this.rateWindows.has(bucketKey) && this.rateWindows.size >= this.maxRateLimitBuckets) {
          this.pruneRateWindows(now);
        }
        const existingBucket = this.rateWindows.get(bucketKey);
        const hits = (existingBucket?.hits ?? []).filter((ts) => ts > cutoff);
        if (hits.length >= matchedEndpoint.rateLimit.maxRequests) {
          this.rateWindows.set(bucketKey, {
            hits,
            expiresAt: (hits[hits.length - 1] ?? now) + matchedEndpoint.rateLimit.windowMs,
          });
          throw new RateLimitExceededError(matchedEndpoint.path, matchedEndpoint.rateLimit);
        }
        hits.push(now);
        this.rateWindows.set(bucketKey, {
          hits,
          expiresAt: now + matchedEndpoint.rateLimit.windowMs,
        });
      }

      if (matchedEndpoint.permission) {
        if (!this.authorization) {
          throw new AuthorizationError(
            `Endpoint "${matchedEndpoint.path}" requires AuthorizationEngine to verify "${matchedEndpoint.permission.scope}:${matchedEndpoint.permission.action}".`,
          );
        }
        const projectIdKey = matchedEndpoint.permission.projectIdParam;
        const resourceIdKey = matchedEndpoint.permission.resourceIdParam;
        const projectId =
          projectIdKey && Object.prototype.hasOwnProperty.call(matchedParams, projectIdKey)
            ? matchedParams[projectIdKey]
            : undefined;
        const resourceId =
          resourceIdKey && Object.prototype.hasOwnProperty.call(matchedParams, resourceIdKey)
            ? matchedParams[resourceIdKey]
            : undefined;
        this.authorization.authorizeOrThrow({
          principal: resolvedPrincipal!,
          scope: matchedEndpoint.permission.scope,
          action: matchedEndpoint.permission.action,
          ...(projectId !== undefined ? { projectId } : {}),
          ...(resourceId !== undefined ? { resourceId } : {}),
        });
      }

      const validatedBody = matchedEndpoint.validateBody
        ? matchedEndpoint.validateBody(input.body)
        : input.body;

      const req: ApiRequest = {
        requestId,
        method: input.method,
        path: input.path,
        headers,
        params: matchedParams,
        query: input.query ?? {},
        body: validatedBody,
        ...(resolvedPrincipal ? { principal: resolvedPrincipal } : {}),
      };

      const executeEndpoint = async (): Promise<ApiResponse> => {
        const raw = await matchedEndpoint!.handler(req);
        if (
          raw !== null &&
          typeof raw === 'object' &&
          'status' in raw &&
          'body' in raw &&
          'headers' in raw &&
          typeof (raw as ApiResponse).status === 'number' &&
          typeof (raw as ApiResponse).headers === 'object' &&
          (raw as ApiResponse).headers !== null
        ) {
          return raw as ApiResponse;
        }
        return {
          status: 200,
          headers: { 'x-request-id': requestId, 'content-type': 'application/json' },
          body: raw,
        };
      };

      const chain = this.middlewares.reduceRight<() => Promise<ApiResponse>>(
        (next, mw) => () => mw(req, next),
        executeEndpoint,
      );

      return await chain();
    } catch (error) {
      const normalized = normalizeError(error, 'API_INTERNAL_ERROR');
      const status = mapErrorStatus(normalized);
      const safeError = redactSensitiveData(normalized.toJSON()) as Record<string, unknown>;
      if (status === 500) {
        delete safeError['cause'];
        if (normalized.code === 'API_INTERNAL_ERROR') {
          safeError['message'] = 'An unexpected internal error occurred.';
        }
      }
      const payload: ApiErrorPayload = {
        ok: false,
        requestId,
        error: safeError as unknown as ReturnType<ValdevraError['toJSON']>,
      };
      return {
        status,
        headers: { 'x-request-id': requestId, 'content-type': 'application/json' },
        body: payload,
      };
    }
  }

  private pruneRateWindows(now: number): void {
    for (const [key, bucket] of this.rateWindows.entries()) {
      if (bucket.expiresAt <= now) {
        this.rateWindows.delete(key);
      }
    }
    while (this.rateWindows.size >= this.maxRateLimitBuckets) {
      const oldestKey = this.rateWindows.keys().next().value;
      if (oldestKey === undefined) break;
      this.rateWindows.delete(oldestKey);
    }
  }
}
