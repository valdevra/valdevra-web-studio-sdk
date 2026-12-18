import { DependencyError, OperationalError, ValidationError } from '@valdevra/core';
import { createId, createTimestamp, deepClone } from '@valdevra/utilities';

export type PlanTaskStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'skipped';

export interface PlanTask {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly assignedAgentId?: string;
  readonly dependsOn: readonly string[];
  readonly status: PlanTaskStatus;
  readonly acceptanceCriteria?: readonly string[];
  readonly output?: string;
  readonly error?: string;
  readonly updatedAt: string;
}

export interface PlanRevision {
  readonly version: number;
  readonly reason: string;
  readonly timestamp: string;
}

export interface ReActStep {
  readonly index: number;
  readonly thought: string;
  readonly action?: string;
  readonly observation?: string;
  readonly timestamp: string;
}

export interface ExecutionPlan {
  readonly id: string;
  readonly projectId: string;
  readonly objective: string;
  readonly version: number;
  readonly tasks: readonly PlanTask[];
  readonly revisions: readonly PlanRevision[];
  readonly trace: readonly ReActStep[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PlanProgress {
  readonly total: number;
  readonly completed: number;
  readonly inProgress: number;
  readonly pending: number;
  readonly failed: number;
  readonly blocked: number;
  readonly skipped: number;
  readonly percentComplete: number;
}

export interface PlanVerificationResult {
  readonly complete: boolean;
  readonly issues: readonly string[];
}

export interface PlanTaskInput {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly assignedAgentId?: string;
  readonly dependsOn?: readonly string[];
  readonly acceptanceCriteria?: readonly string[];
}

function validateTaskGraph(tasks: readonly { readonly id: string; readonly dependsOn: readonly string[] }[]): void {
  const byId = new Map<string, readonly string[]>();
  for (const task of tasks) {
    if (!task.id.trim()) {
      throw new ValidationError('Plan task id must be non-empty.', { code: 'PLAN_TASK_INVALID' });
    }
    if (byId.has(task.id)) {
      throw new ValidationError(`Duplicate plan task id "${task.id}".`, {
        code: 'PLAN_TASK_DUPLICATE',
      });
    }
    byId.set(task.id, task.dependsOn);
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (!byId.has(dep)) {
        throw new DependencyError(`Plan task "${task.id}" depends on unknown task "${dep}".`, {
          code: 'PLAN_DEPENDENCY_MISSING',
        });
      }
    }
  }

  const state = new Map<string, 'visiting' | 'visited'>();
  const visit = (id: string, stack: string[]): void => {
    const cur = state.get(id);
    if (cur === 'visiting') {
      throw new DependencyError(`Circular plan task dependency: ${[...stack, id].join(' -> ')}`, {
        code: 'PLAN_DEPENDENCY_CYCLE',
      });
    }
    if (cur === 'visited') return;
    state.set(id, 'visiting');
    for (const dep of byId.get(id) ?? []) {
      visit(dep, [...stack, id]);
    }
    state.set(id, 'visited');
  };

  for (const id of byId.keys()) {
    visit(id, []);
  }
}

/**
 * Dependency-aware execution planner with cycle detection, topological ordering,
 * dynamic plan revision, progress evaluation, completion checks, and ReAct trace steps.
 */
export class PlanningEngine {
  private readonly plans = new Map<string, ExecutionPlan>();
  private readonly maxPlans: number;
  private readonly maxTraceEntries: number;
  private readonly maxRevisions: number;

  constructor(
    options: {
      readonly maxPlans?: number;
      readonly maxTraceEntries?: number;
      readonly maxRevisions?: number;
    } = {},
  ) {
    this.maxPlans =
      options.maxPlans !== undefined && Number.isFinite(options.maxPlans)
        ? Math.max(1, Math.floor(options.maxPlans))
        : 500;
    this.maxTraceEntries =
      options.maxTraceEntries !== undefined && Number.isFinite(options.maxTraceEntries)
        ? Math.max(1, Math.floor(options.maxTraceEntries))
        : 500;
    this.maxRevisions =
      options.maxRevisions !== undefined && Number.isFinite(options.maxRevisions)
        ? Math.max(1, Math.floor(options.maxRevisions))
        : 200;
  }

  public createPlan(input: {
    readonly id?: string;
    readonly projectId: string;
    readonly objective: string;
    readonly tasks: readonly PlanTaskInput[];
  }): ExecutionPlan {
    if (!input.objective.trim()) {
      throw new ValidationError('Plan objective must be non-empty.', { code: 'PLAN_OBJECTIVE_EMPTY' });
    }
    const now = createTimestamp();
    const tasks: PlanTask[] = input.tasks.map((t) => ({
      id: t.id.trim(),
      title: t.title.trim(),
      ...(t.description ? { description: t.description } : {}),
      ...(t.assignedAgentId ? { assignedAgentId: t.assignedAgentId } : {}),
      dependsOn: [...(t.dependsOn ?? [])],
      status: 'pending',
      ...(t.acceptanceCriteria ? { acceptanceCriteria: [...t.acceptanceCriteria] } : {}),
      updatedAt: now,
    }));
    validateTaskGraph(tasks);

    const id = input.id ?? createId('pln');
    if (this.plans.has(id)) {
      throw new ValidationError(`Execution plan "${id}" already exists.`, {
        code: 'PLAN_ALREADY_EXISTS',
      });
    }
    const plan: ExecutionPlan = {
      id,
      projectId: input.projectId,
      objective: input.objective.trim(),
      version: 1,
      tasks,
      revisions: [{ version: 1, reason: 'Initial plan created', timestamp: now }],
      trace: [],
      createdAt: now,
      updatedAt: now,
    };
    this.plans.set(plan.id, plan);
    while (this.plans.size > this.maxPlans) {
      const oldest = this.plans.keys().next();
      if (oldest.done) break;
      this.plans.delete(oldest.value);
    }
    return deepClone(plan);
  }

  public getPlan(planId: string): ExecutionPlan | undefined {
    const plan = this.plans.get(planId);
    return plan ? deepClone(plan) : undefined;
  }

  public listPlans(projectId?: string): readonly ExecutionPlan[] {
    return [...this.plans.values()]
      .filter((p) => !projectId || p.projectId === projectId)
      .map((p) => deepClone(p));
  }

  public getTopologicalOrder(planId: string): readonly PlanTask[] {
    const plan = this.requirePlan(planId);
    const byId = new Map(plan.tasks.map((t) => [t.id, t]));
    const visited = new Set<string>();
    const ordered: PlanTask[] = [];
    const visit = (id: string): void => {
      if (visited.has(id)) return;
      visited.add(id);
      const task = byId.get(id);
      if (!task) return;
      for (const dep of task.dependsOn) {
        visit(dep);
      }
      ordered.push(deepClone(task));
    };
    for (const task of plan.tasks) {
      visit(task.id);
    }
    return ordered;
  }

  public getReadyTasks(planId: string): readonly PlanTask[] {
    const plan = this.requirePlan(planId);
    const done = new Set(
      plan.tasks
        .filter((t) => t.status === 'completed' || t.status === 'skipped')
        .map((t) => t.id),
    );
    return plan.tasks
      .filter((t) => t.status === 'pending' && t.dependsOn.every((dep) => done.has(dep)))
      .map((t) => deepClone(t));
  }

  public updateTaskStatus(
    planId: string,
    taskId: string,
    status: PlanTaskStatus,
    details: { readonly output?: string; readonly error?: string } = {},
  ): ExecutionPlan {
    const plan = this.requirePlan(planId);
    let found = false;
    const now = createTimestamp();
    const tasks = plan.tasks.map((task) => {
      if (task.id !== taskId) return task;
      found = true;
      return {
        ...task,
        status,
        ...(details.output !== undefined ? { output: details.output } : {}),
        ...(details.error !== undefined ? { error: details.error } : {}),
        updatedAt: now,
      };
    });
    if (!found) {
      throw new OperationalError(`Task "${taskId}" not found in plan "${planId}".`, {
        code: 'PLAN_TASK_NOT_FOUND',
      });
    }
    const updated: ExecutionPlan = { ...plan, tasks, updatedAt: now };
    this.plans.set(planId, updated);
    return deepClone(updated);
  }

  public revisePlan(
    planId: string,
    input: {
      readonly reason: string;
      readonly addTasks?: readonly PlanTaskInput[];
      readonly removeTaskIds?: readonly string[];
    },
  ): ExecutionPlan {
    const plan = this.requirePlan(planId);
    const now = createTimestamp();
    const removeSet = new Set(input.removeTaskIds ?? []);
    const retained = plan.tasks
      .filter((t) => !removeSet.has(t.id))
      .map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => !removeSet.has(d)) }));
    const additions: PlanTask[] = (input.addTasks ?? []).map((t) => ({
      id: t.id.trim(),
      title: t.title.trim(),
      ...(t.description ? { description: t.description } : {}),
      ...(t.assignedAgentId ? { assignedAgentId: t.assignedAgentId } : {}),
      dependsOn: [...(t.dependsOn ?? [])],
      status: 'pending',
      ...(t.acceptanceCriteria ? { acceptanceCriteria: [...t.acceptanceCriteria] } : {}),
      updatedAt: now,
    }));
    const nextTasks = [...retained, ...additions];
    validateTaskGraph(nextTasks);

    const nextVersion = plan.version + 1;
    const nextRevisions = [...plan.revisions, { version: nextVersion, reason: input.reason, timestamp: now }];
    const revisions =
      nextRevisions.length > this.maxRevisions
        ? nextRevisions.slice(nextRevisions.length - this.maxRevisions)
        : nextRevisions;
    const updated: ExecutionPlan = {
      ...plan,
      version: nextVersion,
      tasks: nextTasks,
      revisions,
      updatedAt: now,
    };
    this.plans.set(planId, updated);
    return deepClone(updated);
  }

  public recordThoughtActionObservation(
    planId: string,
    step: { readonly thought: string; readonly action?: string; readonly observation?: string },
  ): ReActStep {
    const plan = this.requirePlan(planId);
    const now = createTimestamp();
    const entry: ReActStep = {
      index: (plan.trace.at(-1)?.index ?? -1) + 1,
      thought: step.thought,
      ...(step.action !== undefined ? { action: step.action } : {}),
      ...(step.observation !== undefined ? { observation: step.observation } : {}),
      timestamp: now,
    };
    const nextTrace = [...plan.trace, entry];
    const trace =
      nextTrace.length > this.maxTraceEntries
        ? nextTrace.slice(nextTrace.length - this.maxTraceEntries)
        : nextTrace;
    const updated: ExecutionPlan = {
      ...plan,
      trace,
      updatedAt: now,
    };
    this.plans.set(planId, updated);
    return deepClone(entry);
  }

  public evaluateProgress(planId: string): PlanProgress {
    const plan = this.requirePlan(planId);
    const counts = {
      completed: 0,
      inProgress: 0,
      pending: 0,
      failed: 0,
      blocked: 0,
      skipped: 0,
    };
    for (const task of plan.tasks) {
      if (task.status === 'completed') counts.completed += 1;
      else if (task.status === 'in_progress') counts.inProgress += 1;
      else if (task.status === 'pending') counts.pending += 1;
      else if (task.status === 'failed') counts.failed += 1;
      else if (task.status === 'blocked') counts.blocked += 1;
      else if (task.status === 'skipped') counts.skipped += 1;
    }
    const total = plan.tasks.length;
    const resolved = counts.completed + counts.skipped;
    return {
      total,
      ...counts,
      percentComplete: total === 0 ? 100 : Math.round((resolved / total) * 100),
    };
  }

  public verifyCompletion(planId: string): PlanVerificationResult {
    const plan = this.requirePlan(planId);
    const issues: string[] = [];
    for (const task of plan.tasks) {
      if (task.status === 'completed' || task.status === 'skipped') continue;
      issues.push(`Task "${task.id}" (${task.title}) is "${task.status}".`);
    }
    return { complete: issues.length === 0, issues };
  }

  private requirePlan(planId: string): ExecutionPlan {
    const plan = this.plans.get(planId);
    if (!plan) {
      throw new OperationalError(`Execution plan "${planId}" does not exist.`, {
        code: 'PLAN_NOT_FOUND',
      });
    }
    return plan;
  }
}
