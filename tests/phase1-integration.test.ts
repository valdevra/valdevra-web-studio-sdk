import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigurationEngine,
  InMemorySecretProvider,
  createSecretRef,
  defineConfigSchema,
} from '../packages/configuration/src/index.ts';
import { createServiceToken, createStudio } from '../packages/core/src/index.ts';
import { assertSafePath, satisfiesRange } from '../packages/utilities/src/index.ts';

test('phase 1 integration: studio engine + DI + configuration + utilities end-to-end', async () => {
  const studio = createStudio({ name: 'Integration Studio', logLevel: 'debug' });

  const configSchema = defineConfigSchema({
    schemaVersion: '1.0.0',
    defaults: {
      workspaceRoot: '/workspaces/demo',
      apiToken: createSecretRef('API_TOKEN'),
      sdkVersionRange: '^0.1.0',
    },
    fields: {
      workspaceRoot: { type: 'string', required: true },
      apiToken: { type: 'string', secret: true },
      sdkVersionRange: { type: 'string', required: true },
    },
  });

  const secrets = new InMemorySecretProvider({ API_TOKEN: 'tok_live_abc123' });
  const CONFIG_TOKEN = createServiceToken<ConfigurationEngine<typeof configSchema.defaults>>(
    'valdevra.config',
  );

  studio.registry.register(CONFIG_TOKEN, () => {
    return new ConfigurationEngine({
      category: 'sdk',
      environment: 'testing',
      schema: configSchema,
      secretProvider: secrets,
    });
  });

  studio.configure();
  await studio.start();
  assert.equal(studio.state, 'running');

  const cfg = studio.resolve(CONFIG_TOKEN);
  assert.equal(satisfiesRange('0.1.0', cfg.get('sdkVersionRange')), true);

  const safeFile = assertSafePath(cfg.get('workspaceRoot'), 'src/main.ts');
  assert.equal(safeFile, '/workspaces/demo/src/main.ts');

  const serialized = cfg.serializeSafe();
  assert.equal(serialized.includes('tok_live_abc123'), false);

  await studio.dispose();
  assert.equal(studio.state, 'disposed');
  assert.ok(studio.logBuffer.getRecords().length >= 4);
});
