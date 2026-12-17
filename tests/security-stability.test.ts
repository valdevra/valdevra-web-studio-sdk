import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthorizationError,
  ConfigurationEngine,
  createStudioWorkspace,
  deepMerge,
  defineConfigSchema,
  resolveSafeRelativePath,
  safeJsonStringify,
  type SecurityPrincipal,
} from '@valdevra/valdevra-web-studio-sdk';

describe('SDK Security & Stability', () => {
  it('isolates multiple concurrent StudioWorkspace instances with zero shared mutable state', async () => {
    const wsA = createStudioWorkspace({ name: 'tenant-a', logLevel: 'info' });
    const wsB = createStudioWorkspace({ name: 'tenant-b', logLevel: 'info' });
    await Promise.all([wsA.start(), wsB.start()]);

    const aProj = await wsA.createProject({ name: 'Alpha' });
    const bProj = await wsB.createProject({ name: 'Beta' });

    assert.equal(wsA.projects.list().length, 1);
    assert.equal(wsB.projects.list().length, 1);
    assert.equal(wsA.projects.get(bProj.project.id), undefined);
    assert.equal(wsB.projects.get(aProj.project.id), undefined);

    await Promise.all([wsA.dispose(), wsB.dispose()]);
  });

  it('rejects path traversal variants and blocks prototype pollution', () => {
    const badPaths = [
      '../secret.txt',
      '../../etc/passwd',
      'a/../../b',
      '/etc/passwd',
      '\\Windows\\System32\\config',
      'C:\\Users\\admin',
      'file\0name.ts',
    ];
    for (const candidate of badPaths) {
      const res = resolveSafeRelativePath('/projects/p1', candidate);
      assert.equal(res.ok, false, `Expected "${candidate}" to be rejected`);
    }

    const payload = JSON.parse(
      '{"__proto__":{"isAdmin":true},"constructor":{"prototype":{"pwned":true}},"safe":1}',
    ) as Record<string, unknown>;
    const merged = deepMerge({ safe: 0 }, payload);
    assert.equal(merged.safe, 1);
    assert.equal(({} as Record<string, unknown>)['isAdmin'], undefined);
    assert.equal(({} as Record<string, unknown>)['pwned'], undefined);
  });

  it('redacts secrets across logs, configuration, environments, and safe serialization', async () => {
    const ws = createStudioWorkspace({ name: 'redact-ws', logLevel: 'info' });
    await ws.start();

    const secretToken = 'sk_live_never_leak_987654';
    ws.studio.logger.info('Configured external token', { apiKey: secretToken, nested: { password: secretToken } });
    const serializedLogs = JSON.stringify(ws.logs.getRecords());
    assert.equal(serializedLogs.includes(secretToken), false);

    const schema = defineConfigSchema<{ apiToken: string; region: string }>({
      schemaVersion: '1.0.0',
      defaults: { apiToken: '', region: 'us-central1' },
      fields: {
        apiToken: { type: 'string', secret: true },
        region: { type: 'string' },
      },
    });
    const cfg = new ConfigurationEngine({
      category: 'language',
      environment: 'production',
      schema,
      initialValues: { apiToken: secretToken },
    });
    assert.equal(cfg.serializeSafe().includes(secretToken), false);

    const { project } = await ws.createProject({ name: 'Vault' });
    ws.environments.define(
      project.id,
      'production',
      { API_SECRET: secretToken, PUBLIC_HOST: 'example.com' },
      ws.systemPrincipal,
    );
    const safeEnv = ws.environments.exportSafe(project.id, 'production');
    assert.equal(safeEnv['API_SECRET'], '[REDACTED]');
    assert.equal(safeEnv['PUBLIC_HOST'], 'example.com');

    const safeJson = safeJsonStringify({ clientSecret: secretToken, ok: true });
    assert.equal(safeJson.ok, true);
    if (safeJson.ok) {
      assert.equal(safeJson.value.includes(secretToken), false);
    }

    await ws.dispose();
  });

  it('enforces cross-project RBAC isolation and strips wildcards from sandbox policies', async () => {
    const ws = createStudioWorkspace({ name: 'rbac-ws', logLevel: 'warn' });
    await ws.start();

    const p1 = (await ws.createProject({ name: 'Project One' })).project;
    const p2 = (await ws.createProject({ name: 'Project Two' })).project;

    const p1Dev: SecurityPrincipal = {
      id: 'dev_p1',
      kind: 'user',
      roles: ['developer'],
      projectScopes: [p1.id],
    };

    assert.ok(ws.projects.get(p1.id, { principal: p1Dev }));
    assert.throws(() => ws.projects.get(p2.id, { principal: p1Dev }), AuthorizationError);

    const sandboxRun = await ws.sandbox.run(
      {
        projectId: p1.id,
        timeoutMs: 500,
        maxOutputBytes: 1024,
        allowedPermissions: ['*', 'file:*', 'file:read'],
        allowNetwork: false,
      },
      p1Dev,
      (scoped) => scoped.explicitPermissions ?? [],
    );
    assert.equal(sandboxRun.ok, true);
    const grants = sandboxRun.output as string[];
    assert.equal(grants.includes('*'), false);
    assert.equal(grants.includes('file:*'), false);
    assert.equal(grants.includes('file:read'), true);

    await ws.dispose();
  });

  it('handles parallel project creation and concurrent events cleanly within bounded buffers', async () => {
    const ws = createStudioWorkspace({ name: 'stress-ws', logLevel: 'warn' });
    await ws.start();

    let delivered = 0;
    ws.events.on('stress:ping', () => {
      delivered += 1;
    });

    await Promise.all([
      ...Array.from({ length: 30 }, (_, i) => ws.createProject({ name: `Parallel ${i}` })),
      ...Array.from({ length: 100 }, (_, i) => ws.events.emit('stress:ping', { i }, { source: 'test' })),
    ]);

    assert.equal(ws.projects.list().length, 30);
    assert.equal(delivered, 100);
    assert.ok(ws.logs.getRecords().length <= 500);

    await ws.dispose();
  });
});
