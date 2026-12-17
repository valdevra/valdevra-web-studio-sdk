import test from 'node:test';
import assert from 'node:assert/strict';
import { ConfigurationError } from '@valdevra/core';
import {
  ConfigurationEngine,
  InMemorySecretProvider,
  createSecretRef,
  defineConfigSchema,
} from '../src/index.ts';

interface AppConfig extends Record<string, unknown> {
  appName: string;
  port: number;
  debug: boolean;
  db: {
    host: string;
    password: unknown;
  };
}

const schema = defineConfigSchema<AppConfig>({
  schemaVersion: '2.0.0',
  defaults: {
    appName: 'Valdevra App',
    port: 3000,
    debug: false,
    db: {
      host: 'localhost',
      password: createSecretRef('DB_PASSWORD'),
    },
  },
  fields: {
    appName: { type: 'string', required: true, minLength: 2 },
    port: { type: 'number', required: true, min: 1, max: 65535 },
    debug: { type: 'boolean' },
    db: {
      type: 'object',
      required: true,
      children: {
        host: { type: 'string', required: true },
        password: { type: 'string', secret: true },
      },
    },
  },
  migrations: [
    {
      fromVersion: '1.0.0',
      toVersion: '2.0.0',
      migrate: (raw) => ({
        ...raw,
        appName: raw.name ?? raw.appName ?? 'Migrated App',
      }),
    },
  ],
});

test('configuration: builds immutable snapshot, applies env overrides, and redacts secrets', async () => {
  const secretProvider = new InMemorySecretProvider({
    DB_PASSWORD: 'super-secret-db-password-999',
  });

  const engine = new ConfigurationEngine({
    category: 'project',
    environment: 'production',
    schema,
    initialValues: { appName: 'Commerce Platform' },
    environmentOverrides: {
      production: { port: 8080, debug: false },
    },
    secretProvider,
  });

  const snap = engine.getSnapshot();
  assert.equal(snap.data.port, 8080);
  assert.equal(snap.revision, 1);
  assert.equal(Object.isFrozen(snap.data), true);

  const safeJson = engine.serializeSafe();
  assert.equal(safeJson.includes('super-secret-db-password-999'), false);
  assert.equal(safeJson.includes('[REDACTED]'), true);

  const resolved = await engine.resolveSecrets();
  assert.equal((resolved.db as Record<string, unknown>).password, 'super-secret-db-password-999');
});

test('configuration: migrates older schema versions and validates runtime updates', () => {
  const engine = new ConfigurationEngine({
    category: 'sdk',
    schema,
    initialSchemaVersion: '1.0.0',
    initialValues: { name: 'Legacy Studio' } as unknown as Partial<AppConfig>,
  });

  assert.equal(engine.get('appName'), 'Legacy Studio');

  const updated = engine.update({ port: 4200 });
  assert.equal(updated.revision, 2);
  assert.equal(updated.data.port, 4200);

  assert.throws(() => engine.update({ port: 99999 }), ConfigurationError);
});
