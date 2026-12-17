import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FrameworkRegistry,
  NextJsAdapter,
  NodeJsAdapter,
  ReactViteAdapter,
  TechnologyDetector,
  ToolchainRegistry,
  VALDEVRA_ADAPTER_POLICY,
  ValdevraFrameworkAdapter,
  ValdevraFrameworkUnavailableError,
  createDefaultLanguageRegistry,
  createDefaultPackageManagerRegistry,
  inspectPackageCompatibility,
} from '../src/index.ts';

describe('@valdevra/frameworks', () => {
  it('detects React/Vite, Next.js, and Node.js adapters accurately', () => {
    const registry = new FrameworkRegistry();
    registry.register(new ReactViteAdapter());
    registry.register(new NextJsAdapter());
    registry.register(new NodeJsAdapter());
    registry.register(new ValdevraFrameworkAdapter());

    const detected = registry.detectBest({
      files: ['index.html', 'vite.config.ts', 'src/main.tsx'],
      packageJson: { dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' } },
    });
    assert.equal(detected?.adapter.id, 'react-vite');
    assert.equal(
      detected?.adapter.detectVersion?.({
        files: ['index.html'],
        packageJson: { dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' } },
      }),
      '^19.0.0',
    );
    const compat = detected?.adapter.checkCompatibility?.({
      files: ['index.html'],
      packageJson: { dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' } },
    });
    assert.equal(compat?.compatible, true);
    assert.ok(detected?.adapter.planBuild('demo').testCommand);
  });

  it('explicitly blocks ungrounded Valdevra.js execution without inventing APIs', () => {
    const valdevra = new ValdevraFrameworkAdapter();
    assert.equal(valdevra.availability, 'blocked');
    assert.equal(VALDEVRA_ADAPTER_POLICY.status, 'blocked');
    assert.equal(valdevra.detect({ files: ['valdevra.config.ts'] }).matched, false);
    assert.equal(valdevra.detectVersion({ files: ['valdevra.config.ts'] }), undefined);
    const valCompat = valdevra.checkCompatibility({ files: ['valdevra.config.ts'] });
    assert.equal(valCompat.compatible, false);
    assert.throws(() => valdevra.planBuild('demo'), ValdevraFrameworkUnavailableError);
    assert.throws(() => valdevra.getStarterFiles('demo'), ValdevraFrameworkUnavailableError);
  });

  it('validates npm ESM and Node engine compatibility using SemVer', () => {
    const okReport = inspectPackageCompatibility(
      {
        name: '@valdevra/example',
        version: '1.0.0',
        type: 'module',
        sideEffects: false,
        engines: { node: '>=20.0.0' },
      },
      { sdkNodeVersion: '22.0.0' },
    );
    assert.equal(okReport.compatible, true);
    assert.equal(okReport.esmReady, true);
  });

  it('registers 12 honest language adapters, 12 package managers, and reports multi-language TechnologyProfiles', async () => {
    const languages = createDefaultLanguageRegistry();
    const packageManagers = createDefaultPackageManagerRegistry();
    const toolchains = new ToolchainRegistry();
    const frameworks = new FrameworkRegistry();
    frameworks.register(new ReactViteAdapter());
    frameworks.register(new NextJsAdapter());
    frameworks.register(new NodeJsAdapter());

    assert.ok(languages.list().length >= 12);
    assert.ok(packageManagers.list().length >= 12);
    assert.equal(languages.require('rust').capabilities.requiresExternalExecution, true);
    assert.equal(languages.require('rust').capabilities.build, false);
    assert.equal(languages.require('rust').capabilities.execute, false);
    assert.equal(languages.require('typescript').capabilities.requiresExternalExecution, false);

    toolchains.register({
      id: 'cargo',
      displayName: 'Cargo',
      languageIds: ['rust'],
      capabilities: {
        detect: true,
        check: true,
        build: true,
        test: true,
        format: true,
        lint: true,
        runsInBrowser: false,
        requiresExternalExecution: true,
      },
      detect: (files) => files.some((f) => f.endsWith('Cargo.toml')),
    });
    assert.equal(toolchains.list({ languageId: 'rust' }).length, 1);

    const detector = new TechnologyDetector({ languages, frameworks, packageManagers });

    const rustProfile = await detector.detect({
      files: ['Cargo.toml', 'Cargo.lock', 'src/main.rs', 'src/lib.rs', 'Dockerfile', 'notes.zig'],
      readFile: (p) =>
        p === 'Cargo.toml'
          ? '[package]\nname = "cli"\n[dependencies]\nserde = "1.0"\nclap = { version = "4.5" }\n'
          : undefined,
    });
    assert.equal(rustProfile.languages[0]?.id, 'rust');
    assert.equal(rustProfile.packageManagers[0]?.id, 'cargo');
    assert.equal(rustProfile.requiresExternalExecution, true);
    assert.ok(rustProfile.buildSystems.includes('Cargo'));
    assert.ok(rustProfile.deploymentConfigs.includes('Docker'));
    assert.deepEqual(rustProfile.unknownExtensions, ['.zig']);
    assert.ok(rustProfile.warnings.some((w) => w.includes('.zig')));
    assert.equal(rustProfile.manifests[0]?.dependencies.length, 2);

    const pyProfile = await detector.detect({
      files: ['pyproject.toml', 'poetry.lock', 'app/main.py', 'tests/test_api.py'],
    });
    assert.equal(pyProfile.languages[0]?.id, 'python');
    assert.ok(pyProfile.packageManagers.some((p) => p.id === 'poetry'));
    assert.ok(pyProfile.testingTools.includes('pytest / unittest'));
    assert.equal(pyProfile.requiresExternalExecution, true);

    const goProfile = await detector.detect({
      files: ['go.mod', 'cmd/server/main.go', 'cmd/server/main_test.go', '.github/workflows/ci.yml'],
      readFile: (p) => (p === 'go.mod' ? 'module ex\nrequire (\n  github.com/go-chi/chi/v5 v5.1.0\n)\n' : undefined),
    });
    assert.equal(goProfile.languages[0]?.id, 'go');
    assert.equal(goProfile.manifests[0]?.dependencies[0]?.name, 'github.com/go-chi/chi/v5');
    assert.ok(goProfile.testingTools.includes('go test'));
    assert.ok(goProfile.deploymentConfigs.includes('GitHub Actions'));

    const javaProfile = await detector.detect({
      files: ['pom.xml', 'src/main/java/App.java'],
    });
    assert.equal(javaProfile.languages[0]?.id, 'java');
    assert.equal(javaProfile.packageManagers[0]?.id, 'maven');
    assert.ok(javaProfile.buildSystems.includes('Maven'));

    const nextMatches = frameworks.detectAll({
      files: ['next.config.mjs', 'app/page.tsx', 'package.json'],
      packageJson: { dependencies: { next: '15.0.0', react: '19.0.0' } },
    });
    assert.ok(nextMatches.length >= 1);
    assert.equal(nextMatches[0]?.adapter.id, 'nextjs');

    const emptyProfile = await detector.detect({ files: [] });
    assert.ok(emptyProfile.warnings.length >= 1);
  });
});
