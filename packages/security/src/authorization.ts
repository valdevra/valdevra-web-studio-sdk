import type { PermissionScope } from '@valdevra/types';
import { createId, createTimestamp } from '@valdevra/utilities';
import { ValdevraError } from '@valdevra/core';

export type PermissionAction =
  | 'read'
  | 'write'
  | 'create'
  | 'update'
  | 'delete'
  | 'execute'
  | 'install'
  | 'activate'
  | 'deploy'
  | 'admin'
  | '*';

export type PermissionString = `${PermissionScope}:${string}`;

export interface SecurityPrincipal {
  readonly id: string;
  readonly kind: 'user' | 'service' | 'plugin' | 'extension' | 'agent';
  readonly roles: readonly string[];
  readonly explicitPermissions?: readonly string[];
  readonly projectScopes?: readonly string[];
}

export interface AuthorizationRequest {
  readonly principal: SecurityPrincipal;
  readonly scope: PermissionScope;
  readonly action: PermissionAction | string;
  readonly resourceId?: string;
  readonly projectId?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AuthorizationDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly matchedRule?: string;
  readonly timestamp: string;
}

export interface AuditEntry {
  readonly id: string;
  readonly timestamp: string;
  readonly principalId: string;
  readonly principalKind: SecurityPrincipal['kind'];
  readonly permission: string;
  readonly projectId?: string;
  readonly resourceId?: string;
  readonly allowed: boolean;
  readonly reason: string;
}

export interface RoleDefinition {
  readonly name: string;
  readonly inherits?: readonly string[];
  readonly permissions: readonly string[];
}

export interface PolicyRule {
  readonly id: string;
  readonly effect: 'allow' | 'deny';
  readonly scope: PermissionScope | '*';
  readonly action: string;
  readonly condition?: (req: AuthorizationRequest) => boolean;
}

export class AuthorizationError extends ValdevraError {
  constructor(message: string, metadata?: Readonly<Record<string, unknown>>) {
    super(message, {
      code: 'AUTHORIZATION_DENIED',
      category: 'security',
      severity: 'high',
      retryable: false,
      ...(metadata !== undefined ? { metadata } : {}),
    });
  }
}

export const DEFAULT_ROLES: readonly RoleDefinition[] = [
  {
    name: 'viewer',
    permissions: [
      'platform:read',
      'project:read',
      'resource:read',
      'file:read',
      'module:read',
      'plugin:read',
      'extension:read',
      'build:read',
      'runtime:read',
      'deployment:read',
      'agent:read',
      'artifact:read',
    ],
  },
  {
    name: 'developer',
    inherits: ['viewer'],
    permissions: [
      'project:create',
      'project:update',
      'resource:write',
      'file:write',
      'file:create',
      'file:delete',
      'module:install',
      'module:activate',
      'plugin:install',
      'plugin:execute',
      'extension:execute',
      'tool:execute',
      'database:read',
      'database:write',
      'runtime:execute',
      'deployment:preview',
      'agent:execute',
      'memory:read',
      'memory:write',
      'artifact:write',
      'workflow:execute',
      'generator:execute',
    ],
  },
  {
    name: 'admin',
    inherits: ['developer'],
    permissions: [
      'project:delete',
      'plugin:admin',
      'database:admin',
      'deployment:deploy',
      'secret:read',
    ],
  },
  {
    name: 'owner',
    inherits: ['admin'],
    permissions: ['*:*'],
  },
  {
    name: 'plugin-sandbox',
    permissions: ['resource:read', 'file:read', 'plugin:execute'],
  },
  {
    name: 'agent',
    inherits: ['viewer'],
    permissions: [
      'file:write',
      'tool:execute',
      'runtime:execute',
      'memory:read',
      'memory:write',
      'artifact:write',
    ],
  },
];

function permissionMatches(pattern: string, targetScope: PermissionScope, targetAction: string): boolean {
  if (pattern === '*:*' || pattern === '*') return true;
  const parts = pattern.split(':');
  if (parts.length !== 2) return false;
  const [patScope, patAction] = parts;
  if (!patScope || !patAction) return false;
  const scopeOk = patScope === '*' || patScope === targetScope;
  const actionOk = patAction === '*' || patAction === targetAction;
  return scopeOk && actionOk;
}

export class AuthorizationEngine {
  private readonly roles = new Map<string, RoleDefinition>();
  private readonly policies: PolicyRule[] = [];
  private readonly auditTrail: AuditEntry[] = [];
  private readonly maxAuditEntries: number;

  constructor(options: { readonly roles?: readonly RoleDefinition[]; readonly maxAuditEntries?: number } = {}) {
    this.maxAuditEntries = Math.max(50, options.maxAuditEntries ?? 500);
    for (const role of options.roles ?? DEFAULT_ROLES) {
      this.roles.set(role.name, role);
    }
  }

  public registerRole(role: RoleDefinition): void {
    this.roles.set(role.name, role);
  }

  public addPolicy(rule: PolicyRule): void {
    this.policies.push(rule);
  }

  public getAuditLog(): readonly AuditEntry[] {
    return [...this.auditTrail];
  }

  public clearAuditLog(): void {
    this.auditTrail.length = 0;
  }

  public resolveRolePermissions(roleName: string, visited = new Set<string>()): Set<string> {
    if (visited.has(roleName)) {
      return new Set();
    }
    visited.add(roleName);
    const role = this.roles.get(roleName);
    if (!role) return new Set();

    const perms = new Set<string>(role.permissions);
    for (const parent of role.inherits ?? []) {
      for (const inherited of this.resolveRolePermissions(parent, visited)) {
        perms.add(inherited);
      }
    }
    return perms;
  }

  public evaluate(request: AuthorizationRequest): AuthorizationDecision {
    const timestamp = createTimestamp();
    const permissionKey = `${request.scope}:${request.action}`;

    // 1. Project isolation check: if principal is restricted to specific projects, enforce it strictly.
    if (
      request.projectId !== undefined &&
      request.principal.projectScopes &&
      !request.principal.projectScopes.includes('*') &&
      !request.principal.projectScopes.includes(request.projectId)
    ) {
      const decision: AuthorizationDecision = {
        allowed: false,
        reason: `Principal "${request.principal.id}" lacks project boundary access for "${request.projectId}".`,
        matchedRule: 'project-isolation',
        timestamp,
      };
      this.recordAudit(request, permissionKey, decision);
      return decision;
    }

    // 2. Explicit deny policies always win (secure by default).
    for (const rule of this.policies) {
      if (rule.effect !== 'deny') continue;
      const scopeOk = rule.scope === '*' || rule.scope === request.scope;
      const actionOk = rule.action === '*' || rule.action === request.action;
      if (scopeOk && actionOk && (!rule.condition || rule.condition(request))) {
        const decision: AuthorizationDecision = {
          allowed: false,
          reason: `Denied by policy rule "${rule.id}".`,
          matchedRule: rule.id,
          timestamp,
        };
        this.recordAudit(request, permissionKey, decision);
        return decision;
      }
    }

    // 3. Explicit allow policies.
    for (const rule of this.policies) {
      if (rule.effect !== 'allow') continue;
      const scopeOk = rule.scope === '*' || rule.scope === request.scope;
      const actionOk = rule.action === '*' || rule.action === request.action;
      if (scopeOk && actionOk && (!rule.condition || rule.condition(request))) {
        const decision: AuthorizationDecision = {
          allowed: true,
          reason: `Allowed by policy rule "${rule.id}".`,
          matchedRule: rule.id,
          timestamp,
        };
        this.recordAudit(request, permissionKey, decision);
        return decision;
      }
    }

    // 4. Role-based and explicit principal permissions.
    const effective = new Set<string>(request.principal.explicitPermissions ?? []);
    for (const roleName of request.principal.roles) {
      for (const perm of this.resolveRolePermissions(roleName)) {
        effective.add(perm);
      }
    }

    for (const perm of effective) {
      if (permissionMatches(perm, request.scope, request.action)) {
        const decision: AuthorizationDecision = {
          allowed: true,
          reason: `Granted via permission "${perm}".`,
          matchedRule: perm,
          timestamp,
        };
        this.recordAudit(request, permissionKey, decision);
        return decision;
      }
    }

    const denied: AuthorizationDecision = {
      allowed: false,
      reason: `Principal "${request.principal.id}" lacks permission "${permissionKey}".`,
      timestamp,
    };
    this.recordAudit(request, permissionKey, denied);
    return denied;
  }

  public authorizeOrThrow(request: AuthorizationRequest): AuthorizationDecision {
    const decision = this.evaluate(request);
    if (!decision.allowed) {
      throw new AuthorizationError(decision.reason, {
        principalId: request.principal.id,
        scope: request.scope,
        action: request.action,
        ...(request.projectId !== undefined ? { projectId: request.projectId } : {}),
        ...(request.resourceId !== undefined ? { resourceId: request.resourceId } : {}),
      });
    }
    return decision;
  }

  private recordAudit(
    request: AuthorizationRequest,
    permission: string,
    decision: AuthorizationDecision,
  ): void {
    this.auditTrail.push({
      id: createId('aud'),
      timestamp: decision.timestamp,
      principalId: request.principal.id,
      principalKind: request.principal.kind,
      permission,
      ...(request.projectId !== undefined ? { projectId: request.projectId } : {}),
      ...(request.resourceId !== undefined ? { resourceId: request.resourceId } : {}),
      allowed: decision.allowed,
      reason: decision.reason,
    });
    if (this.auditTrail.length > this.maxAuditEntries) {
      this.auditTrail.shift();
    }
  }
}

export function createSystemPrincipal(id = 'system'): SecurityPrincipal {
  return Object.freeze({
    id,
    kind: 'service' as const,
    roles: Object.freeze(['owner']),
    projectScopes: Object.freeze(['*']),
  });
}
