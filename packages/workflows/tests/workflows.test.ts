import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseCheckpointStore, WorkflowEngine } from '../src/index.ts';
import { createCancellationToken } from '@valdevra/utilities';
import { InMemoryDatabaseAdapter } from '@valdevra/infrastructure';

describe('@valdevra/workflows', () => {
  it('runs sequential, parallel, conditional, retry, checkpoint, and idempotent workflows', async () => {
    const engine = new WorkflowEngine<{ count: number; attempts: number; branches: string[] }>();
    assert.equal(engine.getCheckpointStore().isDurableAcrossRestarts, false);

    const workflow = {
      id: 'wf-release',
      name: 'Release Workflow',
      steps: [
        {
          kind: 'task' as const,
          id: 'retry-step',
          name: 'Flaky Verify',
          maxAttempts: 2,
          run: ({ state }: { state: { count: number; attempts: number; branches: string[] } }) => {
            state.attempts++;
            if (state.attempts === 1) throw new Error('transient');
            state.count += 1;
          },
        },
        {
          kind: 'parallel' as const,
          id: 'fanout',
          name: 'Parallel Checks',
          branches: [
            {
              kind: 'task' as const,
              id: 'b1',
              name: 'Lint',
              run: ({ state }: { state: { branches: string[] } }) => {
                state.branches.push('lint');
              },
            },
            {
              kind: 'task' as const,
              id: 'b2',
              name: 'Typecheck',
              run: ({ state }: { state: { branches: string[] } }) => {
                state.branches.push('types');
              },
            },
          ],
        },
        {
          kind: 'task' as const,
          id: 'skipped-step',
          name: 'Never Runs',
          when: () => false,
          run: ({ state }: { state: { count: number } }) => {
            state.count = 999;
          },
        },
      ],
    };

    const first = await engine.run(
      workflow,
      { count: 0, attempts: 0, branches: [] },
      { idempotencyKey: 'idem-1' },
    );
    assert.equal(first.status, 'completed');
    assert.equal(first.state.count, 1);
    assert.equal(first.state.branches.length, 2);
    assert.equal(first.stepOutcomes[2]?.status, 'skipped');

    const replay = await engine.run(
      workflow,
      { count: 0, attempts: 0, branches: [] },
      { idempotencyKey: 'idem-1' },
    );
    assert.equal(replay.deduplicatedByIdempotencyKey, true);

    const token = createCancellationToken();
    token.cancel('stop');
    const cancelled = await engine.run(workflow, { count: 0, attempts: 0, branches: [] }, { token });
    assert.equal(cancelled.status, 'cancelled');
  });

  it('persists checkpoints via DatabaseCheckpointStore and resumes partial workflow runs', async () => {
    const db = new InMemoryDatabaseAdapter();
    await db.connect();
    const store = new DatabaseCheckpointStore<{ stepOneDone: boolean; stepTwoDone: boolean }>(db);
    assert.equal(store.isDurableAcrossRestarts, false);

    let failSecond = true;
    let stepOneExecutions = 0;

    const workflow = {
      id: 'wf-resumable',
      name: 'Resumable Workflow',
      steps: [
        {
          kind: 'task' as const,
          id: 'step-1',
          name: 'Prepare',
          run: ({ state }: { state: { stepOneDone: boolean; stepTwoDone: boolean } }) => {
            stepOneExecutions++;
            state.stepOneDone = true;
          },
        },
        {
          kind: 'task' as const,
          id: 'step-2',
          name: 'Finalize',
          run: ({ state }: { state: { stepOneDone: boolean; stepTwoDone: boolean } }) => {
            if (failSecond) throw new Error('Simulated crash');
            state.stepTwoDone = true;
          },
        },
      ],
    };

    const engine = new WorkflowEngine({ checkpointStore: store });
    const failed = await engine.run(
      workflow,
      { stepOneDone: false, stepTwoDone: false },
      { runId: 'run_resume_1' },
    );
    assert.equal(failed.status, 'failed');
    assert.equal(stepOneExecutions, 1);

    failSecond = false;
    const resumed = await engine.resume(workflow, 'run_resume_1');
    assert.equal(resumed.status, 'completed');
    assert.equal(resumed.resumedFromCheckpoint, true);
    assert.equal(stepOneExecutions, 1);
    assert.equal(resumed.state.stepOneDone, true);
    assert.equal(resumed.state.stepTwoDone, true);

    assert.equal(engine.getRun('run_resume_1')?.status, 'completed');
    assert.equal(engine.listRuns('wf-resumable').length, 1);

    const checkpoints = await store.list('wf-resumable');
    assert.equal(checkpoints.length, 1);
    assert.equal(await store.delete('run_resume_1'), true);
    assert.equal((await store.list('wf-resumable')).length, 0);
  });
});
