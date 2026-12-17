import { performance } from 'node:perf_hooks';
import { createServiceToken, createStudio } from '../packages/core/src/index.ts';
import { ConfigurationEngine, defineConfigSchema } from '../packages/configuration/src/index.ts';
import { satisfiesRange, resolveSafeRelativePath } from '../packages/utilities/src/index.ts';

function measure(label: string, iterations: number, fn: () => void): void {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const elapsedMs = performance.now() - start;
  const perOpUs = (elapsedMs * 1000) / iterations;
  console.log(`${label}: ${iterations} ops in ${elapsedMs.toFixed(2)}ms (${perOpUs.toFixed(2)} us/op)`);
}

measure('createStudio() instantiation', 1000, () => {
  createStudio({ name: 'Bench Studio' });
});

const studio = createStudio({ name: 'DI Bench' });
const TOKEN_A = createServiceToken<{ id: number }>('bench.a');
const TOKEN_B = createServiceToken<{ aId: number }>('bench.b');
studio.registry.register(TOKEN_A, () => ({ id: 42 }));
studio.registry.register(TOKEN_B, (ctx) => ({ aId: ctx.resolve(TOKEN_A).id }), {
  dependencies: [TOKEN_A],
});

measure('ServiceRegistry.resolve() singleton', 10000, () => {
  studio.resolve(TOKEN_B);
});

const schema = defineConfigSchema({
  schemaVersion: '1.0.0',
  defaults: { name: 'Bench', port: 3000 },
  fields: {
    name: { type: 'string', required: true },
    port: { type: 'number', required: true, min: 1, max: 65535 },
  },
});

measure('ConfigurationEngine initialization + snapshot', 1000, () => {
  new ConfigurationEngine({ category: 'sdk', schema });
});

measure('satisfiesRange() SemVer evaluation', 10000, () => {
  satisfiesRange('1.4.2', '^1.2.0');
});

measure('resolveSafeRelativePath() traversal check', 10000, () => {
  resolveSafeRelativePath('/workspaces/app', 'src/components/Button.tsx');
});
