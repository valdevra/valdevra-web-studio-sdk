import test from 'node:test';
import assert from 'node:assert/strict';
import { ValidationError } from '@valdevra/core';
import { AuthorizationError, type SecurityPrincipal } from '@valdevra/security';
import {
  AUTONOMOUS_GENERATOR_STAGES,
  createStudioWorkspace,
} from '../src/index.ts';
import * as agentsSubpath from '../src/subpaths/agents.ts';
import * as orchestrationSubpath from '../src/subpaths/orchestration.ts';
import * as evaluationSubpath from '../src/subpaths/evaluation.ts';
import * as generatorSubpath from '../src/subpaths/autonomous-generator.ts';

const developer: SecurityPrincipal = {
  id: 'dev_1',
  kind: 'user',
  roles: ['developer'],
  projectScopes: ['*'],
};

const viewer: SecurityPrincipal = {
  id: 'viewer_1',
  kind: 'user',
  roles: ['viewer'],
  projectScopes: ['*'],
};

async function createStartedWorkspace() {
  const ws = createStudioWorkspace({ name: 'Generator Test Workspace', logLevel: 'error' });
  await ws.start();
  return ws;
}

test('AUTONOMOUS_GENERATOR_STAGES exposes 30 stages and autonomous mode produces real files and honest delivery report', async () => {
  assert.equal(AUTONOMOUS_GENERATOR_STAGES.length, 30);
  const ws = await createStartedWorkspace();
  try {
    assert.equal(ws.autonomousGenerator.isDurableAcrossRestarts, false);
    assert.equal(ws.autonomousGenerator.getStageCatalog().length, 30);

    const run = await ws.autonomousGenerator.start({
      projectName: 'Acme Ledger',
      idea: 'Build a billing and invoice tracking dashboard with customer records and analytics metrics.',
      mode: 'autonomous',
      features: ['invoice-export', 'audit-trail'],
      principal: developer,
    });

    assert.equal(run.status, 'completed');
    assert.ok(run.projectId);
    assert.ok(run.filesTouched.length >= 6);
    assert.ok(run.symbolIndex.length >= 1);
    assert.equal(run.buildReport?.ok, true);
    assert.ok(run.buildReport?.artifact?.id);
    assert.equal(run.qualityGates.length, 6);

    const report = run.deliveryReport;
    assert.ok(report);
    assert.ok(report.implemented.length > 0);
    assert.ok(Array.isArray(report.partiallyImplemented));
    assert.ok(Array.isArray(report.unimplemented));
    assert.ok(report.requiresExternalExecution.length > 0);
    assert.ok(report.honestyNotice.trim().length > 0);

    const files = await ws.projects.getFilesystem(run.projectId).listFiles('', { principal: developer });
    assert.ok(files.includes('README.md'));
    assert.ok(files.includes('package.json'));
  } finally {
    await ws.dispose();
  }
});

test('supervised and interactive modes pause at expected checkpoints, record feedback, and resume to completion', async () => {
  const ws = await createStartedWorkspace();
  try {
    const sup1 = await ws.autonomousGenerator.start({
      projectName: 'Sup Portal',
      idea: 'Create a customer support portal with ticket workflows and reporting.',
      mode: 'supervised',
      principal: developer,
    });
    assert.equal(sup1.status, 'paused');
    assert.equal(sup1.currentStageIndex, 5);

    const sup2 = await ws.autonomousGenerator.resume(sup1.runId, {
      feedback: 'Keep ticket statuses simple.',
    });
    assert.equal(sup2.status, 'paused');
    assert.equal(sup2.currentStageIndex, 8);
    assert.ok(sup2.team.length >= 3);
    assert.deepEqual(sup2.feedbackHistory, ['Keep ticket statuses simple.']);

    const supDone = await ws.autonomousGenerator.resume(sup2.runId, {
      skipRemainingPauses: true,
    });
    assert.equal(supDone.status, 'completed');

    const inter1 = await ws.autonomousGenerator.start({
      projectName: 'Interactive App',
      idea: 'Simple inventory catalog for warehouse items.',
      mode: 'interactive',
      principal: developer,
    });
    assert.equal(inter1.status, 'paused');
    assert.equal(inter1.currentStageIndex, 1);
    const inter2 = await ws.autonomousGenerator.resume(inter1.runId, {
      feedback: 'Confirmed scope',
      skipRemainingPauses: true,
    });
    assert.equal(inter2.status, 'completed');
    assert.ok(inter2.feedbackHistory.includes('Confirmed scope'));
  } finally {
    await ws.dispose();
  }
});

test('continueProject (targeted), existing_project mode, and analyzeProjectImpact preserve existing files and frameworks', async () => {
  const ws = await createStartedWorkspace();
  try {
    const { project } = await ws.createProject({
      name: 'Existing Node API',
      framework: 'nodejs',
      blueprintId: 'api-service',
      initialFiles: {
        'src/core.ts': 'export const core = 1;\n',
        'src/mid.ts': "import { core } from './core.ts';\nexport const mid = core + 1;\n",
        'src/top.ts': "import { mid } from './mid.ts';\nexport const top = mid + 1;\n",
        'src/untouched.ts': 'export const untouched = "keep-me";\n',
      },
      principal: developer,
    });

    const impact = await ws.autonomousGenerator.analyzeProjectImpact(
      project.id,
      ['src/core.ts'],
      developer,
    );
    assert.deepEqual(impact.directlyAffected, ['src/mid.ts']);
    assert.deepEqual(impact.transitivelyAffected, ['src/top.ts']);

    const targeted = await ws.autonomousGenerator.continueProject({
      projectId: project.id,
      objective: 'Add webhook signature verification feature',
      features: ['webhook-verify'],
      principal: developer,
    });
    assert.equal(targeted.status, 'completed');
    const fs = ws.projects.getFilesystem(project.id);
    assert.equal(
      await fs.readText('src/untouched.ts', { principal: developer }),
      'export const untouched = "keep-me";\n',
    );
    const allFiles = await fs.listFiles('', { principal: developer });
    assert.ok(allFiles.some((f) => f.startsWith('src/features/')));

    const existingRun = await ws.autonomousGenerator.start({
      projectId: project.id,
      projectName: project.name,
      idea: 'Document and add health check feature',
      mode: 'existing_project',
      principal: developer,
    });
    assert.equal(existingRun.status, 'completed');
    assert.equal(existingRun.framework, 'nodejs');
  } finally {
    await ws.dispose();
  }
});

test('validation errors, failing quality gates, and blocked Valdevra.js framework halt honestly', async () => {
  const ws = await createStartedWorkspace();
  try {
    await assert.rejects(
      () => ws.autonomousGenerator.start({ projectName: '   ', idea: 'Valid idea here', principal: developer }),
      (err: unknown) => err instanceof ValidationError && err.code === 'GENERATOR_PROJECT_NAME_EMPTY',
    );
    await assert.rejects(
      () => ws.autonomousGenerator.start({ projectName: 'Valid', idea: '   ', principal: developer }),
      (err: unknown) => err instanceof ValidationError && err.code === 'GENERATOR_IDEA_EMPTY',
    );

    const shortIdea = await ws.autonomousGenerator.start({
      projectName: 'Tiny',
      idea: 'hi',
      principal: developer,
    });
    assert.equal(shortIdea.status, 'failed');
    assert.equal(shortIdea.errorCode, 'QUALITY_GATE_FAILED');

    const missingRunner = await ws.autonomousGenerator.start({
      projectName: 'Strict Tests',
      idea: 'Build a task tracking workspace with projects and users.',
      requireExternalTestExecution: true,
      principal: developer,
    });
    assert.equal(missingRunner.status, 'failed');
    assert.equal(missingRunner.qualityGates.find((g) => g.id === 'tests')?.status, 'failed');

    const failingRunner = await ws.autonomousGenerator.start({
      projectName: 'Failing Tests',
      idea: 'Build a task tracking workspace with projects and users.',
      principal: developer,
      providers: {
        testRunner: ({ projectId }) => ({
          projectId,
          total: 2,
          passed: 1,
          failed: 1,
          skipped: 0,
          durationMs: 5,
          failures: [{ name: 'smoke', message: 'expected 1 to equal 2' }],
        }),
      },
    });
    assert.equal(failingRunner.status, 'failed');
    assert.equal(failingRunner.qualityGates.find((g) => g.id === 'tests')?.status, 'failed');

    const fakeToken = 'sk_' + 'live_1234567890abcdefghij';
    const unsafeRun = await ws.autonomousGenerator.start({
      projectName: 'Unsafe App',
      idea: 'Build a blog platform with editorial articles.',
      principal: developer,
      providers: {
        stageHandlers: {
          '19-feature-workflows': async ({ writeFile }) => {
            await writeFile('src/bad.ts', `export const k = '${fakeToken}';\nexport const x = eval('1+1');\n`);
            return { summary: 'Injected unsafe fixture for gate test.' };
          },
        },
      },
    });
    assert.equal(unsafeRun.status, 'failed');
    assert.equal(unsafeRun.qualityGates.find((g) => g.id === 'security')?.status, 'failed');
    assert.ok(unsafeRun.securityFindings.length >= 2);

    const valdevraRun = await ws.autonomousGenerator.start({
      projectName: 'Valdevra Blocked',
      idea: 'Build a dashboard with Valdevra.js framework.',
      framework: 'valdevra-js',
      principal: developer,
    });
    assert.equal(valdevraRun.status, 'failed');
    assert.equal(valdevraRun.errorCode, 'VALDEVRA_FRAMEWORK_SOURCE_MISSING');
    assert.equal(
      valdevraRun.stages.find((s) => s.id === '07-technology-selection')?.status,
      'blocked',
    );
  } finally {
    await ws.dispose();
  }
});

test('approval gates (destructive + production), cancel, retryFailedStage, RBAC, subpaths, and dispose work cleanly', async () => {
  const ws = await createStartedWorkspace();
  try {
    await assert.rejects(
      () =>
        ws.autonomousGenerator.start({
          projectName: 'Forbidden',
          idea: 'Viewer should not execute generator.',
          principal: viewer,
        }),
      AuthorizationError,
    );

    const { project } = await ws.createProject({
      name: 'Approval Target',
      blueprintId: 'saas-dashboard',
      initialFiles: { 'src/legacy.ts': 'export const old = true;\n' },
      principal: developer,
    });

    const waitDestructive = await ws.autonomousGenerator.start({
      projectId: project.id,
      projectName: project.name,
      idea: 'Remove legacy file and prepare production rollout.',
      mode: 'existing_project',
      targetEnvironment: 'production',
      destructiveChanges: [{ path: 'src/legacy.ts', reason: 'Deprecated' }],
      principal: developer,
    });
    assert.equal(waitDestructive.status, 'waiting_approval');
    assert.equal(waitDestructive.pendingApproval?.category, 'destructive');

    ws.agentApprovals.decide(waitDestructive.pendingApproval!.id, {
      approved: true,
      decidedBy: developer.id,
    });
    const waitProd = await ws.autonomousGenerator.resume(waitDestructive.runId);
    assert.equal(waitProd.status, 'completed');
    // Stage 28 runs in autonomous mode; verify legacy deletion occurred after approval
    const filesAfter = await ws.projects.getFilesystem(project.id).listFiles('', { principal: developer });
    assert.equal(filesAfter.includes('src/legacy.ts'), false);

    // Production approval + rejection in autonomous mode
    const waitProdAuto = await ws.autonomousGenerator.start({
      projectName: 'Prod Reject',
      idea: 'Build a SaaS analytics dashboard for production.',
      targetEnvironment: 'production',
      principal: developer,
    });
    assert.equal(waitProdAuto.status, 'waiting_approval');
    assert.equal(waitProdAuto.pendingApproval?.category, 'production');
    ws.agentApprovals.decide(waitProdAuto.pendingApproval!.id, {
      approved: false,
      decidedBy: developer.id,
      note: 'Hold release',
    });
    const rejected = await ws.autonomousGenerator.resume(waitProdAuto.runId);
    assert.equal(rejected.status, 'cancelled');
    assert.equal(rejected.errorCode, 'GENERATOR_APPROVAL_REJECTED');

    // cancel()
    const paused = await ws.autonomousGenerator.start({
      projectName: 'Cancel Me',
      idea: 'Build a small content site for cancellation test.',
      mode: 'supervised',
      principal: developer,
    });
    const cancelled = ws.autonomousGenerator.cancel(paused.runId, 'user cancelled');
    assert.equal(cancelled.status, 'cancelled');

    // retryFailedStage()
    let attempts = 0;
    const transient = await ws.autonomousGenerator.start({
      projectName: 'Retry App',
      idea: 'Build a small workspace for retry testing.',
      principal: developer,
      providers: {
        stageHandlers: {
          '03-domain-modeling': () => {
            attempts += 1;
            if (attempts === 1) throw new Error('transient failure');
            return { summary: 'Recovered on retry.' };
          },
        },
      },
    });
    assert.equal(transient.status, 'failed');
    const recovered = await ws.autonomousGenerator.retryFailedStage(transient.runId);
    assert.equal(recovered.status, 'completed');
    assert.equal(attempts, 2);

    // Subpath exports
    assert.equal(typeof agentsSubpath.AgentRegistry, 'function');
    assert.equal(typeof orchestrationSubpath.AgentRuntime, 'function');
    assert.equal(typeof evaluationSubpath.AgentEvaluator, 'function');
    assert.equal(typeof generatorSubpath.AutonomousAppGenerator, 'function');

    // Register an agent to verify StudioWorkspace.dispose() disposes it
    ws.agents.register({ id: 'disposable', name: 'Disp', role: 'r', allowedTools: [] });
  } finally {
    await ws.dispose();
  }
  assert.equal(ws.agents.getRecord('disposable')?.state, 'disposed');
});

test('AutonomousAppGenerator sanitizes digit-leading/multiline names and fails cleanly on hook errors', async () => {
  const ws = await createStartedWorkspace();
  try {
    const weird = await ws.autonomousGenerator.start({
      projectName: '2026 Zylox\nexport const injected = 1;',
      idea: 'Build a minimal zylox tracker.',
      mode: 'autonomous',
      principal: developer,
    });
    assert.equal(weird.status, 'completed');
    const fs = ws.projects.getFilesystem(weird.projectId!);
    const domainTypes = await fs.readText('src/domain/types.ts', { principal: developer });
    const envExample = await fs.readText('.env.example', { principal: developer });
    assert.match(domainTypes, /^\/\/ Generated domain schema contracts for 2026 Zylox export const injected = 1;/);
    assert.equal(domainTypes.includes('\nexport const injected'), false);
    assert.match(domainTypes, /export interface App2026[A-Za-z0-9]*Record/);
    assert.match(envExample, /^# Environment configuration template for 2026 Zylox export const injected = 1;/);

    ws.hooks.register({
      id: 'hook-fail-before-run',
      point: 'generator:beforeRun',
      category: 'generator',
      requiredPermission: { scope: 'platform', action: 'admin' },
      handler: () => undefined,
    });
    await assert.rejects(
      () =>
        ws.autonomousGenerator.start({
          projectName: 'Hook Blocked',
          idea: 'Build a small task tracker app.',
          principal: developer,
        }),
      AuthorizationError,
    );
    const failedRun = ws.autonomousGenerator.listRuns().find((r) => r.projectName === 'Hook Blocked');
    assert.equal(failedRun?.status, 'failed');
  } finally {
    await ws.dispose();
  }
});

test('AutonomousAppGenerator emits JSX-ready config and React @types for frontend blueprints and ignores inherited stageHandlers', async () => {
  const ws = await createStartedWorkspace();
  try {
    let inheritedCalled = false;
    const inheritedHandlers = Object.create({
      '03-domain-modeling': () => {
        inheritedCalled = true;
        return { summary: 'should not run' };
      },
    }) as Record<string, () => { summary: string }>;

    const webRun = await ws.autonomousGenerator.start({
      projectName: 'Acme UI',
      idea: 'Build a SaaS dashboard.',
      blueprintId: 'saas-dashboard',
      mode: 'autonomous',
      principal: developer,
      providers: { stageHandlers: inheritedHandlers },
    });
    assert.equal(webRun.status, 'completed');
    assert.equal(inheritedCalled, false);
    const webFs = ws.projects.getFilesystem(webRun.projectId!);
    const webTs = JSON.parse(await webFs.readText('tsconfig.json', { principal: developer })) as {
      compilerOptions: Record<string, unknown>;
    };
    const webPkg = JSON.parse(await webFs.readText('package.json', { principal: developer })) as {
      devDependencies: Record<string, string>;
    };
    assert.equal(webTs.compilerOptions['jsx'], 'react-jsx');
    assert.equal(webTs.compilerOptions['skipLibCheck'], true);
    assert.ok(Array.isArray(webTs.compilerOptions['lib']) && webTs.compilerOptions['lib'].includes('DOM'));
    assert.ok(webPkg.devDependencies['@types/react']);
    assert.ok(webPkg.devDependencies['@types/react-dom']);

    const apiRun = await ws.autonomousGenerator.start({
      projectName: 'Acme API',
      idea: 'Build a REST API service.',
      blueprintId: 'api-service',
      mode: 'autonomous',
      principal: developer,
    });
    assert.equal(apiRun.status, 'completed');
    const apiFs = ws.projects.getFilesystem(apiRun.projectId!);
    const apiTs = JSON.parse(await apiFs.readText('tsconfig.json', { principal: developer })) as {
      compilerOptions: Record<string, unknown>;
    };
    const apiPkg = JSON.parse(await apiFs.readText('package.json', { principal: developer })) as {
      devDependencies: Record<string, string>;
    };
    assert.equal(apiTs.compilerOptions['jsx'], undefined);
    assert.equal(apiTs.compilerOptions['skipLibCheck'], true);
    assert.equal(apiPkg.devDependencies['@types/react'], undefined);
  } finally {
    await ws.dispose();
  }
});

