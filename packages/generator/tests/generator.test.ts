import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BlueprintEngine, GeneratorEngine } from '../src/index.ts';
import { InMemoryStorageAdapter } from '@valdevra/infrastructure';
import { CapabilityRegistry, ProjectManager } from '@valdevra/projects';
import { ValidationError } from '@valdevra/core';

describe('@valdevra/generator', () => {
  it('supports dry-run planning, conflict strategies, and blueprint inheritance', async () => {
    const storage = new InMemoryStorageAdapter();
    const pm = new ProjectManager({ storage });
    const caps = new CapabilityRegistry();
    caps.register({ id: 'core:telemetry', name: 'Telemetry', version: '1.0.0', description: 'Base' });
    caps.register({ id: 'security:rbac', name: 'RBAC', version: '1.0.0', description: 'Sec', dependencies: ['core:telemetry'] });
    caps.register({ id: 'ui:workspace', name: 'UI', version: '1.0.0', description: 'UI', dependencies: ['core:telemetry'] });

    const generator = new GeneratorEngine();
    const blueprints = new BlueprintEngine();
    const project = await pm.create({ name: 'SaaS Portal' });

    const dry = await blueprints.applyToProject(
      'saas-dashboard',
      project.id,
      { projectManager: pm, capabilityRegistry: caps, generator },
      {},
      { dryRun: true },
    );
    assert.equal(dry.templateReports.length, 3);
    assert.equal(await pm.getFilesystem(project.id).exists('src/App.tsx'), false);

    const applied = await blueprints.applyToProject(
      'saas-dashboard',
      project.id,
      { projectManager: pm, capabilityRegistry: caps, generator },
    );
    assert.deepEqual(applied.enabledCapabilities, ['core:telemetry', 'security:rbac', 'ui:workspace']);
    const appCode = await pm.getFilesystem(project.id).readText('src/App.tsx');
    assert.match(appCode, /SaaS Portal/);

    // Re-running with fail conflict policy raises ValidationError
    await assert.rejects(
      () =>
        generator.generate('tpl-saas-shell', { projectName: 'SaaS Portal', projectSlug: 'saas-portal' }, pm.getFilesystem(project.id), {
          conflictStrategy: 'fail',
        }),
      ValidationError,
    );

    const skipped = await generator.generate(
      'tpl-saas-shell',
      { projectName: 'SaaS Portal', projectSlug: 'saas-portal' },
      pm.getFilesystem(project.id),
      { conflictStrategy: 'skip' },
    );
    assert.deepEqual(skipped.skippedPaths, ['src/App.tsx']);
  });

  it('renders if/else/unless blocks, validates templates, and applies ecommerce-store & business-site blueprints', async () => {
    const { renderTemplateString } = await import('../src/index.ts');
    assert.equal(
      renderTemplateString('{{#if a}}yes{{else}}no{{/if}}-{{#unless a}}off{{/unless}}', { a: false }),
      'no-off',
    );
    assert.equal(
      renderTemplateString('{{#if a}}yes{{/if}} {{#if b}}B{{else}}C{{/if}}', { a: true, b: false }),
      'yes C',
    );

    const generator = new GeneratorEngine();
    const invalid = generator.validateTemplate({
      id: '',
      name: 'Bad',
      version: '1.0.0',
      directories: ['../escape'],
      files: [{ path: 'a.ts', content: '' }, { path: 'a.ts', content: '' }],
    });
    assert.equal(invalid.valid, false);
    assert.ok(invalid.errors.length >= 3);

    const storage = new InMemoryStorageAdapter();
    const pm = new ProjectManager({ storage });
    const caps = new CapabilityRegistry();
    caps.register({ id: 'core:telemetry', name: 'Telemetry', version: '1.0.0', description: 'Base' });
    caps.register({ id: 'ui:workspace', name: 'UI', version: '1.0.0', description: 'UI', dependencies: ['core:telemetry'] });
    caps.register({ id: 'content:collections', name: 'CMS', version: '1.0.0', description: 'CMS' });
    caps.register({ id: 'commerce:catalog', name: 'Commerce', version: '1.0.0', description: 'Shop', dependencies: ['core:telemetry'] });
    caps.register({ id: 'marketing:pages', name: 'Marketing', version: '1.0.0', description: 'Pages', dependencies: ['content:collections'] });

    const blueprints = new BlueprintEngine();
    assert.equal(blueprints.list().length, 5);
    for (const bp of blueprints.list()) {
      assert.equal(blueprints.validate(bp.id).valid, true, `Expected ${bp.id} to be valid`);
    }

    const store = await pm.create({ name: 'Acme Shop', framework: 'nextjs' });
    const storeReport = await blueprints.applyToProject(
      'ecommerce-store',
      store.id,
      { projectManager: pm, capabilityRegistry: caps, generator },
      { currency: 'EUR' },
    );
    assert.deepEqual(storeReport.modules, ['collections', 'catalog', 'cart']);
    assert.equal(storeReport.dependencies['next'], '^15.0.0');
    assert.equal(storeReport.dependencies['react-dom'], '^19.0.0');
    assert.equal(storeReport.postActions.length, 1);
    const storeFs = pm.getFilesystem(store.id);
    assert.match(await storeFs.readText('src/catalog/products.ts'), /EUR/);
    assert.ok(await storeFs.exists('public/products/.keep'));

    const site = await pm.create({ name: 'Northstar', framework: 'react-vite' });
    await blueprints.applyToProject(
      'business-site',
      site.id,
      { projectManager: pm, capabilityRegistry: caps, generator },
      { includeContact: false },
    );
    const home = await pm.getFilesystem(site.id).readText('src/pages/Home.tsx');
    assert.match(home, /<p>Overview<\/p>/);

    // Forbidden prototype-pollution keys in template dependencies are ignored
    const poisonedDeps = JSON.parse('{"__proto__":{"polluted":"yes"},"constructor":"bad","lodash":"^4.17.21"}') as Record<string, string>;
    blueprints.register({
      id: 'poisoned-bp',
      name: 'Poisoned',
      version: '1.0.0',
      description: 'Test',
      framework: 'nodejs',
      capabilities: [],
      dependencies: poisonedDeps,
      templates: [
        {
          id: 'tpl-poisoned',
          name: 'Poisoned Tpl',
          version: '1.0.0',
          dependencies: poisonedDeps,
          devDependencies: poisonedDeps,
          files: [{ path: 'src/ok.ts', content: 'export const ok = true;\n' }],
        },
      ],
    });
    const cleanProj = await pm.create({ name: 'Clean' });
    const cleanReport = await blueprints.applyToProject(
      'poisoned-bp',
      cleanProj.id,
      { projectManager: pm, capabilityRegistry: caps, generator },
    );
    assert.equal(Object.hasOwn(cleanReport.dependencies, '__proto__'), false);
    assert.equal(Object.hasOwn(cleanReport.dependencies, 'constructor'), false);
    assert.equal(Object.hasOwn(cleanReport.devDependencies, '__proto__'), false);
    assert.equal(cleanReport.dependencies['lodash'], '^4.17.21');
    assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  });
});
