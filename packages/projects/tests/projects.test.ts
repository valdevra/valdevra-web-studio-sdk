import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  CapabilityRegistry,
  ExtensionRegistry,
  ModuleRegistry,
  PluginHost,
  ProjectManager,
} from '../src/index.ts';
import { InMemoryStorageAdapter } from '@valdevra/infrastructure';
import { AuthorizationEngine, createSystemPrincipal } from '@valdevra/security';
import { EventBus, HookManager, STANDARD_HOOK_POINTS } from '@valdevra/events';
import { DependencyError, OperationalError, ValidationError } from '@valdevra/core';

describe('@valdevra/projects', () => {
  it('manages project technology metadata, cloning, export/import, hooks, and capability lifecycles', async () => {
    const auth = new AuthorizationEngine();
    const sys = createSystemPrincipal();
    const events = new EventBus();
    const hooks = new HookManager({ authorization: auth });
    const hookTrace: string[] = [];
    hooks.register({
      point: STANDARD_HOOK_POINTS.PROJECT.AFTER_CREATE,
      category: 'project',
      handler: () => {
        hookTrace.push('project:afterCreate');
      },
    });
    hooks.register({
      point: STANDARD_HOOK_POINTS.CAPABILITY.AFTER_ACTIVATE,
      category: 'capability',
      handler: () => {
        hookTrace.push('capability:afterActivate');
      },
    });

    const storage = new InMemoryStorageAdapter();
    const pm = new ProjectManager({ storage, authorization: auth, defaultPrincipal: sys, events, hooks });

    const created = await pm.create({
      name: 'Studio Demo',
      framework: 'react-vite',
      technology: { packageManager: 'pnpm', buildSystem: 'vite', dependencies: { react: '19.0.1' } },
      initialFiles: { 'src/app.ts': 'export const app = 1;' },
    });
    assert.equal(created.technology?.packageManager, 'pnpm');
    const active = await pm.initialize(created.id);
    assert.equal(active.status, 'active');

    const validation = await pm.validate(created.id);
    assert.equal(validation.valid, true);

    const caps = new CapabilityRegistry({ events, hooks });
    caps.register({ id: 'base', name: 'Base', version: '1.0.0', description: 'Base cap' });
    caps.register({
      id: 'auth',
      name: 'Auth',
      version: '1.0.0',
      description: 'Auth cap',
      dependencies: ['base'],
      configSchema: {
        issuer: { type: 'string', required: true },
      },
    });
    caps.register({
      id: 'legacy-auth',
      name: 'Legacy Auth',
      version: '1.0.0',
      description: 'Conflicts',
      conflicts: ['auth'],
    });

    await assert.rejects(() => caps.enableForProject(pm, created.id, ['auth']), ValidationError);
    const enabled = await caps.enableForProject(pm, created.id, ['auth'], {
      principal: sys,
      configs: { auth: { issuer: 'https://auth.valdevra.dev' } },
    });
    assert.deepEqual(enabled, ['base', 'auth']);
    assert.ok(hookTrace.includes('project:afterCreate'));
    assert.ok(hookTrace.includes('capability:afterActivate'));
    await assert.rejects(() => caps.enableForProject(pm, created.id, ['legacy-auth']), DependencyError);

    const exported = await pm.exportProject(created.id);
    const cloned = await pm.clone(created.id, 'Cloned Studio');
    assert.notEqual(cloned.id, created.id);
    const imported = await pm.importProject(JSON.stringify(exported));
    assert.equal(await pm.getFilesystem(imported.id).readText('src/app.ts'), 'export const app = 1;');

    await pm.archive(cloned.id);
    assert.equal(pm.get(cloned.id)?.status, 'archived');
    assert.equal(await pm.delete(cloned.id), true);
  });

  it('supports module uninstall, plugin update/deactivate/uninstall, crash isolation, and extension toggling', async () => {
    const auth = new AuthorizationEngine();
    const actor = createSystemPrincipal();
    const hooks = new HookManager({ authorization: auth });
    const plugins = new PluginHost({ authorization: auth, hooks });
    const modules = new ModuleRegistry({ authorization: auth });
    const extensions = new ExtensionRegistry();

    modules.register({ id: 'mod-analytics', name: 'Analytics', version: '1.0.0' });
    await modules.install('p1', 'mod-analytics', { principal: actor });
    const act = await modules.activate('p1', 'mod-analytics', { principal: actor });
    assert.equal(act.active, true);
    assert.equal(await modules.uninstall('p1', 'mod-analytics', { principal: actor }), true);

    plugins.register({
      id: 'plg-boom',
      name: 'Buggy Plugin',
      version: '1.0.0',
      permissions: ['file:read'],
      execute: () => {
        throw new Error('Unhandled plugin failure');
      },
    });
    await plugins.install('p1', 'plg-boom', actor);
    const pluginRun = await plugins.execute('p1', 'plg-boom', {}, actor);
    assert.equal(pluginRun.ok, false);

    const updated = plugins.update(
      'p1',
      {
        id: 'plg-boom',
        name: 'Fixed Plugin',
        version: '1.1.0',
        permissions: ['file:read'],
        execute: () => 'ok-now',
      },
      actor,
    );
    assert.equal(updated.version, '1.1.0');
    plugins.deactivate('p1', 'plg-boom', actor);
    await assert.rejects(() => plugins.execute('p1', 'plg-boom', {}, actor));
    plugins.activate('p1', 'plg-boom', actor);
    const goodRun = await plugins.execute('p1', 'plg-boom', {}, actor);
    assert.equal(goodRun.ok, true);
    assert.equal(await plugins.uninstall('p1', 'plg-boom', actor), true);

    extensions.register({
      id: 'ext-panel',
      name: 'Inspector Panel',
      version: '1.0.0',
      kind: 'ui-panel',
      contribution: { slot: 'right-sidebar' },
    });
    extensions.setEnabled('ext-panel', false);
    assert.equal(extensions.list('ui-panel', { onlyEnabled: true }).length, 0);
  });

  it('infers runtime target for nodejs, nextjs, and browser frameworks', async () => {
    const pm = new ProjectManager({ storage: new InMemoryStorageAdapter() });
    const api = await pm.create({ name: 'API', framework: 'nodejs' });
    const web = await pm.create({ name: 'Next App', framework: 'nextjs' });
    const spa = await pm.create({ name: 'SPA', framework: 'react-vite' });
    const override = await pm.create({
      name: 'Edge API',
      framework: 'nodejs',
      technology: { runtime: 'edge' },
    });

    assert.equal(api.technology?.runtime, 'node');
    assert.equal(web.technology?.runtime, 'hybrid');
    assert.equal(spa.technology?.runtime, 'browser');
    assert.equal(override.technology?.runtime, 'edge');
  });

  it('restores archived projects, rejects restore on active projects, and stores universal language metadata', async () => {
    const events = new EventBus();
    const seen: string[] = [];
    events.on('project:restored', () => {
      seen.push('restored');
    });
    const pm = new ProjectManager({ storage: new InMemoryStorageAdapter(), events });
    const proj = await pm.create({
      name: 'Rust Gateway',
      framework: 'axum',
      projectType: 'backend-service',
      languages: ['rust', 'sql'],
      technology: { language: 'rust', packageManager: 'cargo', runtime: 'native' },
    });
    assert.deepEqual(proj.languages, ['rust', 'sql']);
    assert.equal(proj.projectType, 'backend-service');
    assert.equal(proj.technology?.packageManager, 'cargo');

    await pm.initialize(proj.id);
    await assert.rejects(() => pm.restore(proj.id), (err: unknown) => {
      return err instanceof OperationalError && err.code === 'PROJECT_NOT_ARCHIVED';
    });

    await pm.archive(proj.id);
    const restored = await pm.restore(proj.id);
    assert.equal(restored.status, 'active');
    assert.deepEqual(seen, ['restored']);
  });
});
