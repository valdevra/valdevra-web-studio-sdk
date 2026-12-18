import { LifecycleError, ValidationError } from '@valdevra/core';
import {
  createTimestamp,
  deepClone,
  deepFreeze,
  isForbiddenKey,
  isPlainObject,
  safeJsonParse,
} from '@valdevra/utilities';
import type {
  AgentDefinition,
  AgentExecutionLimits,
  AgentType,
} from './valdevra-core.ts';

export type { AgentDefinition, AgentExecutionLimits, AgentType } from './valdevra-core.ts';

export const AGENT_TYPES: readonly AgentType[] = Object.freeze([
  'llm',
  'sequential',
  'parallel',
  'loop',
  'custom',
  'tool_using',
  'coordinator',
  'planner',
  'research',
  'coder',
  'reviewer',
  'debugger',
  'verifier',
]);

const AGENT_TYPE_SET = new Set<string>(AGENT_TYPES);

export type AgentLifecycleState =
  | 'registered'
  | 'initialized'
  | 'configured'
  | 'running'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'disposed';

export const VALID_AGENT_TRANSITIONS: Readonly<Record<AgentLifecycleState, readonly AgentLifecycleState[]>> =
  Object.freeze({
    registered: Object.freeze(['initialized', 'configured', 'running', 'disposed'] as const),
    initialized: Object.freeze(['configured', 'running', 'disposed'] as const),
    configured: Object.freeze(['running', 'initialized', 'disposed'] as const),
    running: Object.freeze(['paused', 'completed', 'failed', 'cancelled', 'disposed'] as const),
    paused: Object.freeze(['running', 'cancelled', 'failed', 'disposed'] as const),
    completed: Object.freeze(['configured', 'running', 'disposed'] as const),
    failed: Object.freeze(['configured', 'running', 'disposed'] as const),
    cancelled: Object.freeze(['configured', 'running', 'disposed'] as const),
    disposed: Object.freeze([] as const),
  });

export function canTransitionAgentState(
  from: AgentLifecycleState,
  to: AgentLifecycleState,
): boolean {
  return VALID_AGENT_TRANSITIONS[from].includes(to);
}

export interface AgentRegistrationRecord {
  readonly definition: AgentDefinition;
  readonly state: AgentLifecycleState;
  readonly registeredAt: string;
  readonly updatedAt: string;
  readonly runCount: number;
  readonly lastError?: string;
}

export interface AgentValidationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly definition?: AgentDefinition;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function containsForbiddenKeys(value: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof value !== 'object' || value === null) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenKeys(item, seen));
  }
  for (const key of Object.keys(value)) {
    if (isForbiddenKey(key)) return true;
    if (containsForbiddenKeys((value as Record<string, unknown>)[key], seen)) return true;
  }
  return false;
}

/**
 * Validates programmatic or declarative JSON agent definitions before registration.
 */
export function validateAgentDefinition(raw: unknown): AgentValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { valid: false, errors: ['Agent definition must be a plain object.'] };
  }
  if (containsForbiddenKeys(raw)) {
    errors.push('Agent definition contains forbidden prototype-pollution keys.');
  }

  const id = raw['id'];
  if (typeof id !== 'string' || !id.trim()) {
    errors.push('Agent "id" must be a non-empty string.');
  }
  const name = raw['name'];
  if (typeof name !== 'string' || !name.trim()) {
    errors.push('Agent "name" must be a non-empty string.');
  }
  const role = raw['role'];
  if (typeof role !== 'string' || !role.trim()) {
    errors.push('Agent "role" must be a non-empty string.');
  }
  const allowedTools = raw['allowedTools'];
  if (!isStringArray(allowedTools)) {
    errors.push('Agent "allowedTools" must be an array of tool name strings.');
  }

  const type = raw['type'];
  if (type !== undefined && (typeof type !== 'string' || !AGENT_TYPE_SET.has(type))) {
    errors.push(`Agent "type" must be one of: ${AGENT_TYPES.join(', ')}.`);
  }

  const limits = raw['limits'];
  if (limits !== undefined) {
    if (!isPlainObject(limits)) {
      errors.push('Agent "limits" must be a plain object.');
    } else {
      for (const field of ['maxSteps', 'maxToolCalls', 'timeoutMs', 'maxDelegationDepth', 'maxIterations']) {
        const val = limits[field];
        if (val !== undefined && !isPositiveFinite(val)) {
          errors.push(`Agent "limits.${field}" must be a positive finite number.`);
        }
      }
    }
  }

  const optionalStringFields = ['description', 'purpose', 'instructions', 'model', 'providerId'] as const;
  for (const field of optionalStringFields) {
    const val = raw[field];
    if (val !== undefined && typeof val !== 'string') {
      errors.push(`Agent "${field}" must be a string.`);
    }
  }

  const optionalStringArrayFields = ['capabilities', 'permissions', 'subAgents'] as const;
  for (const field of optionalStringArrayFields) {
    const val = raw[field];
    if (val !== undefined && !isStringArray(val)) {
      errors.push(`Agent "${field}" must be an array of strings.`);
    }
  }

  const memoryScopes = raw['memoryScopes'];
  if (memoryScopes !== undefined) {
    const allowedScopes = new Set(['project', 'user', 'agent']);
    if (!isStringArray(memoryScopes) || memoryScopes.some((s) => !allowedScopes.has(s))) {
      errors.push('Agent "memoryScopes" may only include "project", "user", or "agent".');
    }
  }

  const handler = raw['handler'];
  if (handler !== undefined && typeof handler !== 'function') {
    errors.push('Agent "handler" must be a function.');
  }

  const metadata = raw['metadata'];
  if (metadata !== undefined && !isPlainObject(metadata)) {
    errors.push('Agent "metadata" must be a plain object.');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const rawDef = raw as unknown as AgentDefinition;
  const definition: AgentDefinition = Object.freeze({
    ...rawDef,
    id: (id as string).trim(),
    name: (name as string).trim(),
    role: (role as string).trim(),
    allowedTools: Object.freeze([...(allowedTools as string[])]),
    ...(rawDef.capabilities !== undefined
      ? { capabilities: Object.freeze([...rawDef.capabilities]) }
      : {}),
    ...(rawDef.permissions !== undefined
      ? { permissions: Object.freeze([...rawDef.permissions]) }
      : {}),
    ...(rawDef.subAgents !== undefined
      ? { subAgents: Object.freeze([...rawDef.subAgents]) }
      : {}),
    ...(rawDef.memoryScopes !== undefined
      ? { memoryScopes: Object.freeze([...rawDef.memoryScopes]) }
      : {}),
    ...(rawDef.limits !== undefined ? { limits: Object.freeze({ ...rawDef.limits }) } : {}),
    ...(rawDef.metadata !== undefined
      ? { metadata: deepFreeze(deepClone(rawDef.metadata)) }
      : {}),
  });

  return { valid: true, errors: [], definition };
}

interface MutableAgentRecord {
  definition: AgentDefinition;
  state: AgentLifecycleState;
  readonly registeredAt: string;
  updatedAt: string;
  runCount: number;
  lastError: string | undefined;
}

/**
 * Registry and lifecycle state machine for VWS autonomous agents.
 */
export class AgentRegistry {
  private readonly records = new Map<string, MutableAgentRecord>();

  public register(definition: AgentDefinition, options: { readonly replace?: boolean } = {}): AgentRegistrationRecord {
    const validation = validateAgentDefinition(definition);
    if (!validation.valid || !validation.definition) {
      throw new ValidationError(`Invalid agent definition: ${validation.errors.join(' ')}`, {
        code: 'AGENT_DEFINITION_INVALID',
        metadata: { errors: validation.errors },
      });
    }
    const normalized = validation.definition;
    if (this.records.has(normalized.id) && !options.replace) {
      throw new ValidationError(`Agent "${normalized.id}" is already registered.`, {
        code: 'AGENT_ALREADY_REGISTERED',
        metadata: { agentId: normalized.id },
      });
    }
    const now = createTimestamp();
    const record: MutableAgentRecord = {
      definition: normalized,
      state: 'registered',
      registeredAt: now,
      updatedAt: now,
      runCount: 0,
      lastError: undefined,
    };
    this.records.set(normalized.id, record);
    return this.snapshot(record);
  }

  public registerFromJson(rawJson: string, options: { readonly replace?: boolean } = {}): AgentRegistrationRecord {
    const parsed = safeJsonParse<unknown>(rawJson);
    if (!parsed.ok) {
      throw new ValidationError(`Failed to parse declarative agent JSON: ${parsed.error}`, {
        code: 'AGENT_JSON_INVALID',
      });
    }
    const validation = validateAgentDefinition(parsed.value);
    if (!validation.valid || !validation.definition) {
      throw new ValidationError(`Invalid declarative agent config: ${validation.errors.join(' ')}`, {
        code: 'AGENT_DEFINITION_INVALID',
        metadata: { errors: validation.errors },
      });
    }
    return this.register(validation.definition, options);
  }

  public get(id: string): AgentDefinition | undefined {
    return this.records.get(id)?.definition;
  }

  public getRecord(id: string): AgentRegistrationRecord | undefined {
    const rec = this.records.get(id);
    return rec ? this.snapshot(rec) : undefined;
  }

  public list(): readonly AgentDefinition[] {
    return [...this.records.values()].map((r) => r.definition);
  }

  public listRecords(): readonly AgentRegistrationRecord[] {
    return [...this.records.values()].map((r) => this.snapshot(r));
  }

  public has(id: string): boolean {
    return this.records.has(id);
  }

  public unregister(id: string): boolean {
    return this.records.delete(id);
  }

  public configure(
    id: string,
    patch: Partial<Omit<AgentDefinition, 'id'>>,
  ): AgentRegistrationRecord {
    const rec = this.requireRecord(id);
    const merged: AgentDefinition = {
      ...rec.definition,
      ...patch,
      id: rec.definition.id,
    };
    const validation = validateAgentDefinition(merged);
    if (!validation.valid || !validation.definition) {
      throw new ValidationError(`Invalid agent configuration update: ${validation.errors.join(' ')}`, {
        code: 'AGENT_DEFINITION_INVALID',
      });
    }
    if (rec.state !== 'configured') {
      this.assertTransition(rec, 'configured');
      rec.state = 'configured';
    }
    rec.definition = validation.definition;
    rec.updatedAt = createTimestamp();
    return this.snapshot(rec);
  }

  public transition(
    id: string,
    nextState: AgentLifecycleState,
    options: { readonly errorMessage?: string } = {},
  ): AgentRegistrationRecord {
    const rec = this.requireRecord(id);
    this.assertTransition(rec, nextState);
    rec.state = nextState;
    rec.updatedAt = createTimestamp();
    if (nextState === 'failed') {
      rec.lastError = options.errorMessage ?? 'Agent execution failed';
    } else if (nextState === 'running' || nextState === 'completed') {
      rec.lastError = undefined;
    }
    return this.snapshot(rec);
  }

  public incrementRunCount(id: string): void {
    const rec = this.records.get(id);
    if (rec) {
      rec.runCount += 1;
      rec.updatedAt = createTimestamp();
    }
  }

  public dispose(id: string): void {
    const rec = this.records.get(id);
    if (!rec) return;
    if (rec.state !== 'disposed') {
      rec.state = 'disposed';
      rec.updatedAt = createTimestamp();
    }
  }

  public disposeAll(): void {
    const now = createTimestamp();
    for (const rec of this.records.values()) {
      rec.state = 'disposed';
      rec.updatedAt = now;
    }
  }

  private requireRecord(id: string): MutableAgentRecord {
    const rec = this.records.get(id);
    if (!rec) {
      throw new LifecycleError(`Agent "${id}" is not registered.`, {
        code: 'AGENT_NOT_FOUND',
        metadata: { agentId: id },
      });
    }
    return rec;
  }

  private assertTransition(rec: MutableAgentRecord, nextState: AgentLifecycleState): void {
    if (!canTransitionAgentState(rec.state, nextState)) {
      throw new LifecycleError(
        `Invalid agent lifecycle transition for "${rec.definition.id}": "${rec.state}" -> "${nextState}".`,
        {
          code: 'AGENT_INVALID_TRANSITION',
          metadata: { agentId: rec.definition.id, from: rec.state, to: nextState },
        },
      );
    }
  }

  private snapshot(rec: MutableAgentRecord): AgentRegistrationRecord {
    return {
      definition: rec.definition,
      state: rec.state,
      registeredAt: rec.registeredAt,
      updatedAt: rec.updatedAt,
      runCount: rec.runCount,
      ...(rec.lastError !== undefined ? { lastError: rec.lastError } : {}),
    };
  }
}
