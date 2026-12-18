import { OperationalError, ValidationError } from '@valdevra/core';
import { AuthorizationError, type SecurityPrincipal } from '@valdevra/security';
import {
  createId,
  createTimestamp,
  deepClone,
  deepFreeze,
  deepMerge,
  isPlainObject,
  redactObject,
  type CancellationToken,
} from '@valdevra/utilities';
import type {
  AgentDefinition,
  AgentTool,
  ToolApprovalCallback,
  ToolBroker,
  ToolCredentialProvider,
  ToolCredentialReference,
} from './valdevra-core.ts';

export type { ToolCredentialProvider, ToolCredentialReference } from './valdevra-core.ts';

export interface ToolCredentialMetadata {
  readonly name: string;
  readonly scope: string;
  readonly projectId?: string;
  readonly expiresAtMs?: number;
  readonly revoked: boolean;
}

interface StoredCredential extends ToolCredentialMetadata {
  readonly value: string;
  readonly allowedPrincipalIds?: readonly string[];
}

/**
 * In-memory credential vault for authenticated tools.
 * Raw credential values are never returned from listing APIs or error payloads.
 */
export class InMemoryToolCredentialProvider implements ToolCredentialProvider {
  public readonly isDurableAcrossRestarts = false;
  private readonly credentials = new Map<string, StoredCredential>();

  private keyFor(name: string, scope: string, projectId?: string): string {
    return JSON.stringify([projectId ?? null, scope, name]);
  }

  public set(input: {
    readonly name: string;
    readonly scope: string;
    readonly value: string;
    readonly projectId?: string;
    readonly allowedPrincipalIds?: readonly string[];
    readonly expiresAtMs?: number;
  }): void {
    if (!input.name.trim() || !input.scope.trim()) {
      throw new ValidationError('Credential name and scope must be non-empty.', {
        code: 'CREDENTIAL_INVALID',
      });
    }
    this.credentials.set(this.keyFor(input.name, input.scope, input.projectId), {
      name: input.name,
      scope: input.scope,
      value: input.value,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.allowedPrincipalIds ? { allowedPrincipalIds: [...input.allowedPrincipalIds] } : {}),
      ...(input.expiresAtMs !== undefined ? { expiresAtMs: input.expiresAtMs } : {}),
      revoked: false,
    });
  }

  public revoke(name: string, scope: string, projectId?: string): boolean {
    const key = this.keyFor(name, scope, projectId);
    const existing = this.credentials.get(key);
    if (!existing) return false;
    this.credentials.set(key, { ...existing, revoked: true });
    return true;
  }

  public resolve(input: {
    readonly name: string;
    readonly scope: string;
    readonly projectId: string;
    readonly principal: SecurityPrincipal;
    readonly nowMs?: number;
  }): string | undefined {
    const now = input.nowMs ?? Date.now();
    const entry =
      this.credentials.get(this.keyFor(input.name, input.scope, input.projectId)) ??
      this.credentials.get(this.keyFor(input.name, input.scope, undefined));
    if (!entry || entry.revoked) return undefined;
    if (entry.expiresAtMs !== undefined && now >= entry.expiresAtMs) return undefined;
    if (
      entry.allowedPrincipalIds !== undefined &&
      !entry.allowedPrincipalIds.includes(input.principal.id)
    ) {
      return undefined;
    }
    return entry.value;
  }

  public listMetadata(projectId?: string): readonly ToolCredentialMetadata[] {
    return [...this.credentials.values()]
      .filter((entry) => !projectId || entry.projectId === projectId || entry.projectId === undefined)
      .map(({ value: _secret, allowedPrincipalIds: _principals, ...meta }) => ({ ...meta }));
  }
}

export interface Toolset {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly namespace?: string;
  readonly tools: readonly AgentTool<unknown, unknown>[];
  readonly dispose?: () => Promise<void> | void;
}

interface InstalledToolset {
  readonly toolset: Toolset;
  readonly registeredNames: readonly string[];
  enabled: boolean;
}

/**
 * Manages reusable, optionally namespaced tool collections installed into a ToolBroker.
 */
export class ToolsetRegistry {
  private readonly broker: ToolBroker;
  private readonly installed = new Map<string, InstalledToolset>();

  constructor(broker: ToolBroker) {
    this.broker = broker;
  }

  public install(toolset: Toolset): readonly string[] {
    if (this.installed.has(toolset.id)) {
      throw new ValidationError(`Toolset "${toolset.id}" is already installed.`, {
        code: 'TOOLSET_ALREADY_INSTALLED',
      });
    }
    const registeredNames: string[] = [];
    for (const tool of toolset.tools) {
      const qualifiedName = toolset.namespace ? `${toolset.namespace}:${tool.name}` : tool.name;
      if (this.broker.hasTool(qualifiedName)) {
        for (const rollbackName of registeredNames) {
          this.broker.unregisterTool(rollbackName);
        }
        throw new ValidationError(`Tool "${qualifiedName}" collides with an existing registered tool.`, {
          code: 'TOOL_NAME_COLLISION',
        });
      }
      const wrapped: AgentTool<unknown, unknown> =
        qualifiedName === tool.name ? tool : { ...tool, name: qualifiedName };
      this.broker.registerTool(wrapped);
      registeredNames.push(qualifiedName);
    }
    this.installed.set(toolset.id, { toolset, registeredNames, enabled: true });
    return registeredNames;
  }

  public disable(toolsetId: string): boolean {
    const entry = this.installed.get(toolsetId);
    if (!entry || !entry.enabled) return false;
    for (const name of entry.registeredNames) {
      this.broker.unregisterTool(name);
    }
    entry.enabled = false;
    return true;
  }

  public enable(toolsetId: string): boolean {
    const entry = this.installed.get(toolsetId);
    if (!entry || entry.enabled) return false;
    const registered: string[] = [];
    for (let i = 0; i < entry.toolset.tools.length; i++) {
      const tool = entry.toolset.tools[i]!;
      const qualifiedName = entry.registeredNames[i]!;
      if (this.broker.hasTool(qualifiedName)) {
        for (const rollbackName of registered) {
          this.broker.unregisterTool(rollbackName);
        }
        throw new ValidationError(`Tool "${qualifiedName}" collides with an existing registered tool.`, {
          code: 'TOOL_NAME_COLLISION',
        });
      }
      this.broker.registerTool(qualifiedName === tool.name ? tool : { ...tool, name: qualifiedName });
      registered.push(qualifiedName);
    }
    entry.enabled = true;
    return true;
  }

  public async uninstall(toolsetId: string): Promise<boolean> {
    const entry = this.installed.get(toolsetId);
    if (!entry) return false;
    for (const name of entry.registeredNames) {
      this.broker.unregisterTool(name);
    }
    this.installed.delete(toolsetId);
    if (entry.toolset.dispose) {
      await entry.toolset.dispose();
    }
    return true;
  }

  public list(): readonly {
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly enabled: boolean;
    readonly toolNames: readonly string[];
  }[] {
    return [...this.installed.values()].map((entry) => ({
      id: entry.toolset.id,
      name: entry.toolset.name,
      version: entry.toolset.version,
      enabled: entry.enabled,
      toolNames: [...entry.registeredNames],
    }));
  }

  public async disposeAll(): Promise<void> {
    for (const id of [...this.installed.keys()]) {
      await this.uninstall(id);
    }
  }
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export interface ApprovalRequest {
  readonly id: string;
  readonly projectId: string;
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly action: string;
  readonly category: 'tool' | 'destructive' | 'architecture' | 'dependency' | 'migration' | 'credential' | 'production' | 'other';
  readonly reason: string;
  readonly requestedBy: string;
  readonly inputPreview?: unknown;
  readonly status: ApprovalStatus;
  readonly createdAt: string;
  readonly expiresAtMs?: number;
  readonly decidedAt?: string;
  readonly decidedBy?: string;
  readonly decisionNote?: string;
}

export interface ApprovalDecision {
  readonly approved: boolean;
  readonly decidedBy: string;
  readonly note?: string;
}

/**
 * In-memory approval queue for human-in-the-loop tool calls and sensitive generator actions.
 * Sensitive keys inside input previews are redacted automatically.
 */
export class ApprovalManager {
  public readonly isDurableAcrossRestarts = false;
  private readonly requests = new Map<string, ApprovalRequest>();
  private readonly maxEntries: number;

  constructor(options: { readonly maxEntries?: number } = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? 500);
  }

  public request(input: {
    readonly id?: string;
    readonly projectId: string;
    readonly sessionId?: string;
    readonly agentId?: string;
    readonly action: string;
    readonly category?: ApprovalRequest['category'];
    readonly reason: string;
    readonly requestedBy: string;
    readonly rawInput?: unknown;
    readonly ttlMs?: number;
  }): ApprovalRequest {
    const id = input.id ?? createId('apr');
    if (this.requests.has(id)) {
      throw new ValidationError(`Approval request "${id}" already exists.`, {
        code: 'APPROVAL_ALREADY_EXISTS',
      });
    }
    const preview = isPlainObject(input.rawInput)
      ? redactObject(input.rawInput)
      : Array.isArray(input.rawInput)
        ? redactObject({ items: input.rawInput })['items']
        : input.rawInput !== undefined
          ? deepClone(input.rawInput)
          : undefined;
    const record: ApprovalRequest = {
      id,
      projectId: input.projectId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.agentId ? { agentId: input.agentId } : {}),
      action: input.action,
      category: input.category ?? 'tool',
      reason: input.reason,
      requestedBy: input.requestedBy,
      ...(preview !== undefined ? { inputPreview: preview } : {}),
      status: 'pending',
      createdAt: createTimestamp(),
      ...(input.ttlMs !== undefined && input.ttlMs > 0 ? { expiresAtMs: Date.now() + input.ttlMs } : {}),
    };
    this.requests.set(id, record);
    while (this.requests.size > this.maxEntries) {
      const oldest = this.requests.keys().next();
      if (oldest.done) break;
      this.requests.delete(oldest.value);
    }
    return deepClone(record);
  }

  public get(id: string): ApprovalRequest | undefined {
    const rec = this.requests.get(id);
    if (!rec) return undefined;
    if (rec.status === 'pending' && rec.expiresAtMs !== undefined && Date.now() >= rec.expiresAtMs) {
      const expired: ApprovalRequest = { ...rec, status: 'expired' };
      this.requests.set(id, expired);
      return deepClone(expired);
    }
    return deepClone(rec);
  }

  public list(filter: {
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly status?: ApprovalStatus;
  } = {}): readonly ApprovalRequest[] {
    this.expireStale();
    return [...this.requests.values()]
      .filter(
        (rec) =>
          (!filter.projectId || rec.projectId === filter.projectId) &&
          (!filter.sessionId || rec.sessionId === filter.sessionId) &&
          (!filter.status || rec.status === filter.status),
      )
      .map((rec) => deepClone(rec));
  }

  public listPending(projectId?: string): readonly ApprovalRequest[] {
    return this.list({ ...(projectId ? { projectId } : {}), status: 'pending' });
  }

  public decide(id: string, decision: ApprovalDecision): ApprovalRequest {
    const current = this.get(id);
    if (!current) {
      throw new OperationalError(`Approval request "${id}" does not exist.`, {
        code: 'APPROVAL_NOT_FOUND',
      });
    }
    if (current.status !== 'pending') {
      throw new OperationalError(
        `Approval request "${id}" is already "${current.status}" and cannot be decided again.`,
        { code: 'APPROVAL_ALREADY_DECIDED' },
      );
    }
    const updated: ApprovalRequest = {
      ...current,
      status: decision.approved ? 'approved' : 'rejected',
      decidedAt: createTimestamp(),
      decidedBy: decision.decidedBy,
      ...(decision.note ? { decisionNote: decision.note } : {}),
    };
    this.requests.set(id, updated);
    return deepClone(updated);
  }

  public expireStale(nowMs = Date.now()): number {
    let count = 0;
    for (const [id, rec] of this.requests.entries()) {
      if (rec.status === 'pending' && rec.expiresAtMs !== undefined && nowMs >= rec.expiresAtMs) {
        this.requests.set(id, { ...rec, status: 'expired' });
        count += 1;
      }
    }
    return count;
  }

  /**
   * Creates a ToolApprovalCallback backed by a synchronous/async decider while auditing every request.
   */
  public createCallback(
    resolver: (request: ApprovalRequest) => Promise<ApprovalDecision> | ApprovalDecision,
    options: { readonly sessionId?: string; readonly agentId?: string } = {},
  ): ToolApprovalCallback {
    return async ({ toolName, projectId, principal, input }) => {
      const req = this.request({
        projectId,
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(options.agentId ? { agentId: options.agentId } : {}),
        action: toolName,
        category: 'tool',
        reason: `Tool "${toolName}" requested execution.`,
        requestedBy: principal.id,
        rawInput: input,
      });
      const decision = await resolver(req);
      this.decide(req.id, decision);
      return decision.approved;
    };
  }

  public clear(): void {
    this.requests.clear();
  }
}

export interface AgentToolRunner {
  run(options: {
    readonly agentId: string;
    readonly projectId: string;
    readonly objective: string;
    readonly principal: SecurityPrincipal;
    readonly delegationDepth?: number;
    readonly token?: CancellationToken;
  }): Promise<{ readonly status: string; readonly output: string; readonly data?: unknown }>;
}

function deriveScopedPrincipal(principal: SecurityPrincipal, projectId: string): SecurityPrincipal {
  const scopes = principal.projectScopes;
  if (scopes && !scopes.includes('*') && !scopes.includes(projectId)) {
    throw new AuthorizationError(
      `Principal "${principal.id}" cannot invoke an agent tool in project "${projectId}".`,
      { principalId: principal.id, projectId },
    );
  }
  return deepFreeze({
    id: principal.id,
    kind: principal.kind,
    roles: [...principal.roles],
    ...(principal.explicitPermissions ? { explicitPermissions: [...principal.explicitPermissions] } : {}),
    projectScopes: [projectId],
  });
}

/**
 * Wraps an AgentDefinition as a callable AgentTool with depth tracking and scoped principal boundaries.
 */
export function createAgentTool(options: {
  readonly agent: AgentDefinition;
  readonly runner: AgentToolRunner;
  readonly toolName?: string;
  readonly description?: string;
  readonly requiresApproval?: boolean;
  readonly maxDelegationDepth?: number;
}): AgentTool<{ readonly objective: string; readonly delegationDepth?: number }, { readonly status: string; readonly output: string; readonly data?: unknown }> {
  const maxDepth = Math.max(1, options.maxDelegationDepth ?? options.agent.limits?.maxDelegationDepth ?? 3);
  return {
    name: options.toolName ?? `agent:${options.agent.id}`,
    description:
      options.description ??
      options.agent.description ??
      `Delegate a focused objective to agent "${options.agent.name}" (${options.agent.role}).`,
    kind: 'agent',
    requiresApproval: options.requiresApproval ?? false,
    validateInput(raw: unknown) {
      if (!isPlainObject(raw) || typeof raw['objective'] !== 'string' || !raw['objective'].trim()) {
        throw new ValidationError('Agent tool input must include a non-empty "objective" string.', {
          code: 'AGENT_TOOL_INPUT_INVALID',
        });
      }
      const depth = raw['delegationDepth'];
      if (depth !== undefined && (typeof depth !== 'number' || depth < 0 || !Number.isInteger(depth))) {
        throw new ValidationError('"delegationDepth" must be a non-negative integer.', {
          code: 'AGENT_TOOL_INPUT_INVALID',
        });
      }
      return {
        objective: raw['objective'].trim(),
        ...(depth !== undefined ? { delegationDepth: depth } : {}),
      };
    },
    async execute(input, context) {
      const nextDepth = (input.delegationDepth ?? 0) + 1;
      if (nextDepth > maxDepth) {
        throw new OperationalError(
          `Delegation depth limit (${maxDepth}) exceeded while invoking agent "${options.agent.id}".`,
          { code: 'AGENT_DELEGATION_DEPTH_EXCEEDED', metadata: { agentId: options.agent.id, maxDepth } },
        );
      }
      const childPrincipal = deriveScopedPrincipal(context.principal, context.projectId);
      return options.runner.run({
        agentId: options.agent.id,
        projectId: context.projectId,
        objective: input.objective,
        principal: childPrincipal,
        delegationDepth: nextDepth,
        ...(context.token ? { token: context.token } : {}),
      });
    },
  };
}

export interface ApiOperationSpec {
  readonly operationId: string;
  readonly description: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly requiredParams?: readonly string[];
  readonly credential?: ToolCredentialReference;
  readonly requiresApproval?: boolean;
  readonly timeoutMs?: number;
}

export type ApiOperationExecutor = (request: {
  readonly operation: ApiOperationSpec;
  readonly baseUrl: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly credentials?: Readonly<Record<string, string>>;
  readonly projectId: string;
  readonly token?: CancellationToken;
}) => Promise<unknown> | unknown;

/**
 * Generates AgentTool entries from structured API operation specifications using an explicit executor.
 * Does not execute uncontrolled global network calls on its own.
 */
export function createToolsFromApiSpec(spec: {
  readonly namespace?: string;
  readonly baseUrl: string;
  readonly operations: readonly ApiOperationSpec[];
  readonly executor: ApiOperationExecutor;
}): readonly AgentTool<Readonly<Record<string, unknown>>, unknown>[] {
  let parsedBaseUrl: URL;
  try {
    parsedBaseUrl = new URL(spec.baseUrl);
  } catch {
    throw new ValidationError(`API spec baseUrl "${spec.baseUrl}" is not a valid URL.`, {
      code: 'API_SPEC_BASE_URL_INVALID',
    });
  }
  if (parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') {
    throw new ValidationError(
      `API spec baseUrl "${spec.baseUrl}" must use the http: or https: protocol.`,
      { code: 'API_SPEC_BASE_URL_INVALID' },
    );
  }
  return spec.operations.map((operation) => ({
    name: spec.namespace ? `${spec.namespace}:${operation.operationId}` : operation.operationId,
    description: `${operation.description} (${operation.method} ${operation.path})`,
    kind: operation.credential ? 'authenticated' : 'structured',
    requiresApproval: operation.requiresApproval ?? operation.method === 'DELETE',
    ...(operation.timeoutMs !== undefined ? { timeoutMs: operation.timeoutMs } : {}),
    ...(operation.credential ? { requiredCredentials: [operation.credential] } : {}),
    validateInput(raw: unknown) {
      const obj = raw === undefined || raw === null ? {} : raw;
      if (!isPlainObject(obj)) {
        throw new ValidationError(`Operation "${operation.operationId}" expects an object input.`, {
          code: 'API_TOOL_INPUT_INVALID',
        });
      }
      for (const reqKey of operation.requiredParams ?? []) {
        if (!Object.hasOwn(obj, reqKey) || obj[reqKey] === undefined || obj[reqKey] === '') {
          throw new ValidationError(
            `Operation "${operation.operationId}" is missing required parameter "${reqKey}".`,
            { code: 'API_TOOL_PARAM_MISSING', metadata: { param: reqKey } },
          );
        }
      }
      return deepMerge({}, obj);
    },
    async execute(params, context) {
      return spec.executor({
        operation,
        baseUrl: spec.baseUrl,
        params,
        ...(context.credentials ? { credentials: context.credentials } : {}),
        projectId: context.projectId,
        ...(context.token ? { token: context.token } : {}),
      });
    },
  }));
}
