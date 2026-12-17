import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { VWS_IDENTITY, createStudioWorkspace, createVwsWorkspace } from '../src/index.ts';
import * as CoreSubpath from '../src/subpaths/core.ts';
import * as SecuritySubpath from '../src/subpaths/security.ts';
import * as AuthSubpath from '../src/subpaths/authentication.ts';
import * as ApiSubpath from '../src/subpaths/api.ts';
import * as PluginsSubpath from '../src/subpaths/plugins.ts';
import * as ExtensionsSubpath from '../src/subpaths/extensions.ts';
import * as LanguagesSubpath from '../src/subpaths/languages.ts';

describe('@valdevra/valdevra-web-studio-sdk', () => {
  it('exports frozen canonical VWS project identity metadata and aliases', () => {
    assert.equal(Object.isFrozen(VWS_IDENTITY), true);
    assert.equal(VWS_IDENTITY.fullName, 'Valdevra Web Studio SDK');
    assert.equal(VWS_IDENTITY.shortName, 'VWS');
    assert.equal(VWS_IDENTITY.identifier, 'vws');
    assert.equal(VWS_IDENTITY.packageName, '@valdevra/valdevra-web-studio-sdk');
    assert.equal(VWS_IDENTITY.documentationName, 'VWS Documentation');
    assert.equal(VWS_IDENTITY.sdkReference, 'VWS SDK');
    assert.equal(createVwsWorkspace, createStudioWorkspace);
    const defaultWs = createVwsWorkspace();
    assert.equal(defaultWs.studio.name, 'vws-workspace');
    assert.equal(CoreSubpath.createStudio().name, 'Valdevra Web Studio');
  });
  it('bootstraps a full workspace, exercises subpaths, API/Auth sessions, builds, deploys, and rolls back', async () => {
    assert.ok(typeof CoreSubpath.createStudio === 'function');
    assert.ok(typeof SecuritySubpath.AuthorizationEngine === 'function');
    assert.ok(typeof AuthSubpath.SessionManager === 'function');
    assert.ok(typeof ApiSubpath.ApiRouter === 'function');
    assert.ok(typeof PluginsSubpath.PluginHost === 'function');
    assert.ok(typeof ExtensionsSubpath.ExtensionRegistry === 'function');
    assert.ok(typeof LanguagesSubpath.TechnologyDetector === 'function');

    const ws = createStudioWorkspace({ name: 'test-ws', logLevel: 'warn' });
    assert.ok(ws.languages.list().length >= 12);
    assert.ok(ws.packageManagers.list().length >= 12);
    assert.equal(ws.executionProviders.list().length, 0);
    await ws.start();

    const { project, blueprintReport } = await ws.createProject({
      name: 'Cloud Billing UI',
      blueprintId: 'saas-dashboard',
    });

    assert.equal(project.status, 'active');
    assert.equal(blueprintReport?.enabledCapabilities.includes('ui:workspace'), true);

    const build = await ws.build.buildProject(ws.projects, project.id);
    assert.equal(build.ok, true);

    ws.deployments.registerTarget({
      id: 'prod',
      name: 'Production',
      environment: 'production',
      provider: 'managed-edge',
    });

    const deployment = await ws.deployments.deploy({
      projectId: project.id,
      targetId: 'prod',
      artifactId: build.artifact!.id,
      principal: ws.systemPrincipal,
    });
    assert.equal(deployment.status, 'deployed');

    const rolled = await ws.deployments.rollback({
      deploymentId: deployment.id,
      principal: ws.systemPrincipal,
      reason: 'Verification rollback',
    });
    assert.equal(rolled.status, 'rolled-back');

    const sess = ws.sessions.createSession({
      id: 'usr_admin',
      displayName: 'Admin',
      kind: 'user',
      roles: ['admin'],
    });
    ws.api.register({
      id: 'ping',
      method: 'GET',
      path: '/ping',
      requireAuth: true,
      handler: (req) => ({ ok: true, actor: req.principal?.id }),
    });
    const apiRes = await ws.api.dispatch({
      method: 'GET',
      path: '/ping',
      headers: { Authorization: `Bearer ${sess.token}` },
    });
    assert.equal(apiRes.status, 200);

    await ws.dispose();
  });
});
