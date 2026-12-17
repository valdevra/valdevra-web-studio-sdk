import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {
  InMemoryDatabaseAdapter,
  InMemoryStorageAdapter,
  MigrationRunner,
  ProjectFilesystem,
  collectStreamBytes,
} from '../src/index.ts';
import { NodeStorageAdapter } from '../src/node.ts';
import { AuthorizationEngine, AuthorizationError } from '@valdevra/security';
import { OperationalError, ValidationError } from '@valdevra/core';

describe('@valdevra/infrastructure', () => {
  it('blocks path traversal and enforces file RBAC, copy/move, search, and streams in ProjectFilesystem', async () => {
    const auth = new AuthorizationEngine();
    const storage = new InMemoryStorageAdapter();
    const viewer = { id: 'v1', kind: 'user' as const, roles: ['viewer'] };
    const dev = { id: 'd1', kind: 'user' as const, roles: ['developer'] };

    const pfs = new ProjectFilesystem({
      projectId: 'prj_1',
      storage,
      authorization: auth,
      defaultPrincipal: dev,
    });

    await assert.rejects(() => pfs.writeText('../escape.txt', 'nope'), ValidationError);
    await assert.rejects(() => pfs.writeText('/etc/passwd', 'nope'), ValidationError);
    await assert.rejects(
      () => pfs.writeText('src/index.ts', 'const x = 1;', { principal: viewer }),
      AuthorizationError,
    );

    await pfs.createDirectory('src/nested');
    await pfs.writeText('src/index.ts', 'export const ok = true;');
    assert.equal(await pfs.readText('src/index.ts', { principal: viewer }), 'export const ok = true;');
    assert.deepEqual(await pfs.listFiles(), ['src/index.ts']);

    await pfs.copyFile('src/index.ts', 'src/copy.ts');
    await pfs.moveFile('src/copy.ts', 'src/nested/moved.ts');
    assert.equal(await pfs.exists('src/copy.ts'), false);
    assert.equal(await pfs.readText('src/nested/moved.ts'), 'export const ok = true;');

    const search = await pfs.searchFiles('ok = true', { searchContent: true });
    assert.equal(search.length, 2);

    const stream = await pfs.openReadStream('src/nested/moved.ts');
    assert.ok(stream);
    const bytes = await collectStreamBytes(stream);
    assert.equal(new TextDecoder().decode(bytes), 'export const ok = true;');
  });

  it('supports scope tagging, schema inspection, dry-run migration plan, and destructive guards', async () => {
    const db = new InMemoryDatabaseAdapter({ scope: 'project', projectId: 'prj_1' });
    await db.connect();
    assert.equal(db.scope, 'project');
    assert.equal(db.transactionCapabilities.isolationModel, 'atomic-snapshot');

    const runner = new MigrationRunner(db, [
      {
        version: '1.0.0',
        description: 'Seed default tenant',
        up: async (conn) => {
          await conn.insert('tenants', { id: 't_1', name: 'Acme' });
        },
        down: async (conn) => {
          await conn.deleteById('tenants', 't_1');
        },
      },
      {
        version: '2.0.0',
        description: 'Drop legacy tenant record',
        destructive: true,
        destructiveReason: 'Removes tenant t_1',
        up: async (conn) => {
          await conn.deleteById('tenants', 't_1');
        },
      },
    ]);

    const plan = await runner.planPending();
    assert.deepEqual(plan.pendingVersions, ['1.0.0', '2.0.0']);
    assert.equal(plan.destructiveWarnings.length, 1);

    await assert.rejects(() => runner.applyPending(), OperationalError);
    assert.deepEqual(await runner.applyPending({ allowDestructive: true }), ['1.0.0', '2.0.0']);
    assert.equal(await db.findById('tenants', 't_1'), undefined);

    const schema = await db.inspectSchema();
    assert.ok(schema.some((c) => c.name === '__valdevra_migrations'));

    await assert.rejects(() =>
      db.runInTransaction(async (session) => {
        await session.insert('tenants', { id: 't_2', name: 'Rolled Back' });
        throw new Error('tx failure');
      }),
    );
    assert.equal(await db.findById('tenants', 't_2'), undefined);
  });

  it('reads, copies, moves, and streams safely inside temp directory via NodeStorageAdapter', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'valdevra-node-fs-'));
    try {
      const nodeFs = new NodeStorageAdapter(tmpDir);
      await nodeFs.put('hello/world.txt', 'valdevra');
      await nodeFs.copy('hello/world.txt', 'hello/copy.txt');
      await nodeFs.move('hello/copy.txt', 'hello/moved.txt');
      const loaded = await nodeFs.get('hello/moved.txt');
      assert.equal(new TextDecoder().decode(loaded?.data), 'valdevra');
      await assert.rejects(() => nodeFs.put('../outside.txt', 'bad'), ValidationError);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('emits isolated watch events on mutations with prefix filtering and unsubscribe', async () => {
    const storage = new InMemoryStorageAdapter();
    const pfs = new ProjectFilesystem({ projectId: 'prj_watch', storage });
    const allEvents: string[] = [];
    const srcEvents: string[] = [];

    const unsubAll = pfs.watch((ev) => {
      allEvents.push(`${ev.type}:${ev.path}`);
    });
    const unsubSrc = pfs.watch(
      (ev) => {
        srcEvents.push(`${ev.type}:${ev.path}`);
      },
      { prefix: 'src' },
    );
    const unsubBroken = pfs.watch(() => {
      throw new Error('listener boom');
    });

    await pfs.createDirectory('src/components');
    await pfs.writeText('src/index.ts', 'v1');
    await pfs.writeText('src/index.ts', 'v2');
    await pfs.writeText('README.md', '# hi');
    await pfs.copyFile('src/index.ts', 'src/copy.ts');
    await pfs.moveFile('src/copy.ts', 'src/moved.ts');
    await pfs.deleteFile('src/moved.ts');
    assert.equal(await pfs.deleteFile('src/does-not-exist.ts'), false);

    assert.deepEqual(allEvents, [
      'created:src/components',
      'created:src/index.ts',
      'updated:src/index.ts',
      'created:README.md',
      'copied:src/copy.ts',
      'moved:src/moved.ts',
      'deleted:src/moved.ts',
    ]);
    assert.equal(srcEvents.includes('created:README.md'), false);
    assert.equal(srcEvents.length, 6);

    unsubAll();
    unsubSrc();
    unsubBroken();
    await pfs.writeText('src/after.ts', 'v3');
    assert.equal(allEvents.length, 7);
  });
});
