import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ArtifactRegistry,
  BuildEngine,
  DeploymentEngine,
  EnvironmentManager,
  ExecutionProviderRegistry,
  RuntimeManager,
  SandboxManager,
} from '../src/index.ts';
import { OperationalError } from '@valdevra/core';
import { AuthorizationEngine, AuthorizationError } from '@valdevra/security';
import { InMemoryStorageAdapter } from '@valdevra/infrastructure';
import { ProjectManager } from '@valdevra/projects';

describe('@valdevra/execution', () => {
  it('enforces sandbox ceilings and runtime command registration', async () => {
    const auth = new AuthorizationEngine();
    const dev = { id: 'u_dev', kind: 'user' as const, roles: ['developer'] };
    const runtime = new RuntimeManager(auth);
    runtime.registerCommand('typecheck', ({ args }) => ({ checked: args.length, status: 'clean' }));

    const run = await runtime.execute({
      projectId: 'p1',
      target: 'node',
      command: 'typecheck',
      args: ['tsconfig.json'],
      principal: dev,
    });
    assert.equal(run.ok, true);

    const sandbox = new SandboxManager(auth);
    assert.equal(sandbox.contract.osLevelIsolation, false);
    const tooLarge = await sandbox.run(
      {
        projectId: 'p1',
        timeoutMs: 500,
        maxOutputBytes: 10,
        allowedPermissions: ['file:read'],
        allowNetwork: false,
      },
      dev,
      () => 'a string much longer than 10 bytes',
    );
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.error?.code, 'SANDBOX_OUTPUT_LIMIT_EXCEEDED');
  });

  it('supports build caching, artifact checksum verification/pruning, env validation, deployment rollback & health checks', async () => {
    const auth = new AuthorizationEngine();
    const dev = { id: 'u_dev', kind: 'user' as const, roles: ['developer'] };
    const admin = { id: 'u_adm', kind: 'user' as const, roles: ['admin'] };
    const storage = new InMemoryStorageAdapter();
    const pm = new ProjectManager({ storage });
    const proj = await pm.create({ name: 'Release App', initialFiles: { 'src/index.ts': 'export {};' } });

    const envs = new EnvironmentManager({ authorization: auth });
    envs.define(proj.id, 'production', { PORT: '3000', API_SECRET: 'top-secret' }, admin);
    assert.equal(envs.exportSafe(proj.id, 'production')['API_SECRET'], '[REDACTED]');
    assert.equal(envs.validate(proj.id, 'production', ['PORT', 'API_SECRET']).valid, true);
    assert.deepEqual(envs.validate(proj.id, 'production', ['PORT', 'MISSING_KEY']).missingKeys, ['MISSING_KEY']);

    const artifacts = new ArtifactRegistry(storage);
    const buildEngine = new BuildEngine(artifacts);
    const build1 = await buildEngine.buildProject(pm, proj.id, { useCache: true });
    const build2 = await buildEngine.buildProject(pm, proj.id, { useCache: true });
    assert.equal(build1.ok, true);
    assert.equal(build1.cacheHit, false);
    assert.equal(build2.cacheHit, true);
    assert.equal((await artifacts.verify(build1.artifact!.id)).valid, true);

    await artifacts.publish({ projectId: proj.id, version: '0.2.0', kind: 'bundle', content: 'v2' });
    await artifacts.publish({ projectId: proj.id, version: '0.3.0', kind: 'bundle', content: 'v3' });
    assert.equal(await artifacts.prune(proj.id, 2), 1);

    const latestBuild = await buildEngine.buildProject(pm, proj.id);
    const deployEngine = new DeploymentEngine({ authorization: auth, artifacts });
    deployEngine.registerTarget({ id: 'tgt_prev', name: 'Preview', environment: 'preview', provider: 'edge' });
    deployEngine.registerTarget({ id: 'tgt_prod', name: 'Production', environment: 'production', provider: 'cloud' });

    const previewDep = await deployEngine.deploy({
      projectId: proj.id,
      targetId: 'tgt_prev',
      artifactId: latestBuild.artifact!.id,
      principal: dev,
    });
    assert.equal(previewDep.status, 'deployed');

    await assert.rejects(
      () =>
        deployEngine.deploy({
          projectId: proj.id,
          targetId: 'tgt_prod',
          artifactId: latestBuild.artifact!.id,
          principal: dev,
        }),
      AuthorizationError,
    );

    const prodDep = await deployEngine.deploy({
      projectId: proj.id,
      targetId: 'tgt_prod',
      artifactId: latestBuild.artifact!.id,
      principal: admin,
    });
    assert.equal(prodDep.environment, 'production');
    assert.equal(deployEngine.checkHealth(prodDep.id).healthy, true);

    await assert.rejects(
      () => deployEngine.rollback({ deploymentId: prodDep.id, principal: dev }),
      AuthorizationError,
    );
    const rolledBack = await deployEngine.rollback({
      deploymentId: prodDep.id,
      principal: admin,
      reason: 'Canary regression',
    });
    assert.equal(rolledBack.status, 'rolled-back');
    assert.equal(deployEngine.checkHealth(prodDep.id).healthy, false);
  });

  it('manages runtime process lifecycle, health checks, logs, shutdownAll, and sandbox cancellation/env/history', async () => {
    const { createCancellationToken } = await import('@valdevra/utilities');
    const auth = new AuthorizationEngine();
    const dev = { id: 'u_dev', kind: 'user' as const, roles: ['developer'] };
    const runtime = new RuntimeManager(auth);
    let stopped = false;

    runtime.registerProvider({
      id: 'stub-node-provider',
      supportedTargets: ['node'],
      startProcess: ({ port, log }) => {
        log('Listening on loopback');
        return {
          url: `http://127.0.0.1:${port ?? 4000}`,
          checkHealth: () => ({ healthy: !stopped, detail: stopped ? 'stopped' : 'ready' }),
          stop: () => {
            stopped = true;
          },
        };
      },
    });

    const proc = await runtime.startProcess({
      id: 'dev-server',
      projectId: 'p1',
      name: 'Dev Server',
      target: 'node',
      command: 'dev',
      port: 4173,
      principal: dev,
    });
    assert.equal(proc.status, 'running');
    assert.equal(proc.url, 'http://127.0.0.1:4173');
    assert.equal((await runtime.checkProcessHealth('dev-server')).healthy, true);
    assert.ok(runtime.getProcessLogs('dev-server').length >= 2);
    assert.equal(runtime.listProcesses('p1').length, 1);

    const closed = await runtime.shutdownAll(dev);
    assert.equal(closed.length, 1);
    assert.equal(stopped, true);
    assert.equal((await runtime.checkProcessHealth('dev-server')).healthy, false);

    const sandbox = new SandboxManager(auth);
    const okRun = await sandbox.run(
      {
        projectId: 'p1',
        timeoutMs: 500,
        maxOutputBytes: 1024,
        allowedPermissions: ['file:read'],
        allowNetwork: false,
        env: { MODE: 'preview' },
      },
      dev,
      (_principal, ctx) => ({ mode: ctx.env['MODE'] }),
    );
    assert.equal(okRun.ok, true);
    assert.deepEqual(okRun.output, { mode: 'preview' });
    assert.ok(okRun.outputBytes > 0);

    const token = createCancellationToken();
    token.cancel('user-abort');
    const cancelled = await sandbox.run(
      {
        projectId: 'p1',
        timeoutMs: 500,
        maxOutputBytes: 1024,
        allowedPermissions: ['file:read'],
        allowNetwork: false,
        token,
      },
      dev,
      () => 'never',
    );
    assert.equal(cancelled.ok, false);
    assert.equal(sandbox.getHistory('p1').length, 2);
  });

  it('supports build cancellation/diagnostics, fail-closed protected envs, DeploymentProvider rollback checks, and ExecutionProviderRegistry', async () => {
    const { createCancellationToken } = await import('@valdevra/utilities');
    const auth = new AuthorizationEngine();
    const admin = { id: 'u_adm', kind: 'user' as const, roles: ['admin'] };
    const storage = new InMemoryStorageAdapter();
    const pm = new ProjectManager({ storage });
    const proj = await pm.create({ name: 'Svc', initialFiles: { 'src/main.ts': 'export {};' } });

    // Fail-closed protected environment definition when principal is omitted
    const envs = new EnvironmentManager({ authorization: auth });
    assert.throws(
      () => envs.define(proj.id, 'production', { SECRET: 'x' }),
      AuthorizationError,
    );
    assert.throws(
      () => envs.define(proj.id, 'staging', { SECRET: 'x' }),
      AuthorizationError,
    );
    // Development remains allowed without principal
    assert.equal(envs.define(proj.id, 'development', { PORT: '3000' }).protected, false);
    // Colon-containing projectId and environment names never collide
    envs.define('a:b', 'c' as never, { VAL: 'first' });
    envs.define('a', 'b:c' as never, { VAL: 'second' });
    assert.equal(envs.get('a:b', 'c' as never)?.variables['VAL'], 'first');
    assert.equal(envs.get('a', 'b:c' as never)?.variables['VAL'], 'second');

    // Build diagnostics & cancellation
    const artifacts = new ArtifactRegistry(storage);
    const build = new BuildEngine(artifacts, [
      {
        name: 'lint',
        run: ({ addDiagnostic, token }) => {
          addDiagnostic?.({ severity: 'info', message: 'Lint passed', file: 'src/main.ts', line: 1 });
          token?.cancel('stop-after-lint');
        },
      },
      {
        name: 'never-runs',
        run: () => {
          throw new Error('Should not execute after cancellation');
        },
      },
    ]);
    const token = createCancellationToken();
    const report = await build.buildProject(pm, proj.id, { token });
    assert.equal(report.ok, false);
    assert.equal(report.cancelled, true);
    assert.equal(report.steps.length, 1);
    assert.ok(report.diagnostics.some((d) => d.message === 'Lint passed'));

    // DeploymentProvider with supportsRollback: false
    const art = await artifacts.publish({ projectId: proj.id, version: '1.0.0', kind: 'bundle', content: 'ok' });
    const deploy = new DeploymentEngine({ authorization: auth, artifacts });
    deploy.registerTarget({ id: 't_static', name: 'Static CDN', environment: 'preview', provider: 'cdn-oneway' });
    deploy.registerProvider({
      id: 'cdn-oneway',
      supportsRollback: false,
      deploy: async ({ version }) => ({ url: `https://preview.example.com/${version}`, logs: ['Uploaded to CDN'] }),
    });
    const rec = await deploy.deploy({ projectId: proj.id, targetId: 't_static', artifactId: art.id, principal: admin });
    assert.equal(rec.url, 'https://preview.example.com/1.0.0');
    await assert.rejects(
      () => deploy.rollback({ deploymentId: rec.id, principal: admin }),
      (err: unknown) => err instanceof OperationalError && err.code === 'ROLLBACK_UNSUPPORTED',
    );

    // ExecutionProviderRegistry lifecycle
    const providers = new ExecutionProviderRegistry();
    let disposed = false;
    providers.register({
      id: 'remote-docker',
      displayName: 'Remote Container Runner',
      locality: 'container',
      capabilities: {
        commands: true,
        longRunningProcesses: true,
        filesystemAccess: true,
        networkAccess: false,
        streamingLogs: true,
        cancellation: true,
        osIsolation: true,
        supportedLanguages: ['rust', 'python', 'go'],
      },
      discover: async () => ({ available: true, locality: 'container', detectedRuntimes: { python: '3.12' } }),
      healthCheck: async () => ({ healthy: true, latencyMs: 4 }),
      executeCommand: async () => ({ exitCode: 0, stdout: 'ok', stderr: '', durationMs: 2 }),
      dispose: () => {
        disposed = true;
      },
    });
    assert.equal(providers.list({ locality: 'container' }).length, 1);
    assert.equal(providers.list({ locality: 'browser' }).length, 0);
    await providers.disposeAll();
    assert.equal(disposed, true);
    assert.equal(providers.list().length, 0);
  });
});
