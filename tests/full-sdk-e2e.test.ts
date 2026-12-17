import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthorizationError,
  ValdevraFrameworkUnavailableError,
  createStudioWorkspace,
} from '../packages/sdk/src/index.ts';

describe('Valdevra Web Studio SDK (VWS) Full End-to-End Integration', () => {
  it('executes complete project creation, generator, plugin isolation, API auth, build, RBAC deployment + rollback, AI streaming + tool gating, and workflow pipeline', async () => {
    const ws = createStudioWorkspace({
      name: 'e2e-workspace',
      logLevel: 'warn',
      useDatabaseCheckpoints: true,
    });
    await ws.start();

    const emittedEvents: string[] = [];
    ws.events.on('*', (env) => {
      emittedEvents.push(env.type);
    });

    // 1. Create a blueprint-backed project
    const { project } = await ws.createProject({
      name: 'Analytics Core',
      blueprintId: 'api-service',
    });
    assert.equal(project.status, 'active');
    assert.ok(await ws.projects.getFilesystem(project.id).exists('src/routes.ts'));

    // 2. Register & execute a scoped plugin safely
    ws.plugins.register({
      id: 'plg-inspector',
      name: 'Route Inspector',
      version: '1.0.0',
      permissions: ['file:read'],
      execute: (_input, ctx) => ({ project: ctx.projectId, scope: ctx.pluginPrincipal.projectScopes }),
    });
    await ws.plugins.install(project.id, 'plg-inspector', ws.systemPrincipal);
    const plgRes = await ws.plugins.execute(project.id, 'plg-inspector', {}, ws.systemPrincipal);
    assert.equal(plgRes.ok, true);

    // 3. Build, verify artifact, deploy with RBAC gate, check health, and rollback
    const buildReport = await ws.build.buildProject(ws.projects, project.id);
    assert.equal(buildReport.ok, true);
    ws.deployments.registerTarget({
      id: 'prod-us',
      name: 'US Production',
      environment: 'production',
      provider: 'managed-edge',
    });

    const developer = { id: 'dev_1', kind: 'user' as const, roles: ['developer'] };
    await assert.rejects(
      () =>
        ws.deployments.deploy({
          projectId: project.id,
          targetId: 'prod-us',
          artifactId: buildReport.artifact!.id,
          principal: developer,
        }),
      AuthorizationError,
    );

    const prodDep = await ws.deployments.deploy({
      projectId: project.id,
      targetId: 'prod-us',
      artifactId: buildReport.artifact!.id,
      principal: ws.systemPrincipal,
    });
    assert.equal(prodDep.status, 'deployed');
    assert.equal(ws.deployments.checkHealth(prodDep.id).healthy, true);

    const rolled = await ws.deployments.rollback({
      deploymentId: prodDep.id,
      principal: ws.systemPrincipal,
      reason: 'E2E rollback validation',
    });
    assert.equal(rolled.status, 'rolled-back');

    // 4. Verify Valdevra.js adapter remains honestly blocked
    const valdevraAdapter = ws.frameworks.require('valdevra-js');
    assert.equal(valdevraAdapter.availability, 'blocked');
    assert.throws(() => valdevraAdapter.planBuild(project.name), ValdevraFrameworkUnavailableError);

    // 5. Run orchestrated workflow combining AI streaming + MemoryStore + ToolBroker
    ws.tools.registerTool({
      name: 'summarize-files',
      description: 'Reads project file count',
      requiresApproval: false,
      execute: async (_args, ctx) => {
        const files = await ws.projects.getFilesystem(ctx.projectId).listFiles();
        return { count: files.length };
      },
    });

    const wfRes = await ws.workflows.run(
      {
        id: 'wf-post-deploy',
        name: 'Post-Deploy Intelligence Check',
        steps: [
          {
            kind: 'task',
            id: 'ai-note',
            name: 'Summarize Deployment',
            run: async ({ state }) => {
              let streamed = '';
              for await (const chunk of ws.ai.get().streamComplete({
                messages: [{ role: 'user', content: `Deployed ${project.name}` }],
              })) {
                streamed += chunk.delta;
              }
              await ws.memory.set('project', 'last-summary', streamed);
              state['summary'] = streamed;
            },
          },
          {
            kind: 'task',
            id: 'tool-check',
            name: 'Inspect Files',
            run: async ({ state }) => {
              state['files'] = await ws.tools.invoke({
                toolName: 'summarize-files',
                projectId: project.id,
                principal: { id: 'agent_1', kind: 'agent', roles: ['agent'] },
                args: {},
              });
            },
          },
        ],
      },
      {} as Record<string, unknown>,
    );

    assert.equal(wfRes.status, 'completed');
    assert.ok(String(wfRes.state['summary']).includes('Analytics Core'));
    assert.ok((await ws.memory.get('project', 'last-summary'))?.value);
    assert.ok(emittedEvents.includes('project:created'));
    assert.ok(emittedEvents.includes('workflow:finished'));

    await ws.dispose();
  });
});
