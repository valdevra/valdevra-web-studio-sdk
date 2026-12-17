import fs from 'node:fs';
import path from 'node:path';
import {
  ConfigurationEngine,
  STUDIO_LOGGER_TOKEN,
  createStudioWorkspace,
  defineConfigSchema,
} from '../packages/sdk/src/index.ts';

function benchSync(label: string, iterations: number, fn: () => void): void {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    fn();
  }
  const totalMs = performance.now() - start;
  const usPerOp = (totalMs * 1000) / iterations;
  console.log(`${label.padEnd(38)} ${String(iterations).padStart(6)} ops in ${totalMs.toFixed(2).padStart(7)}ms (${usPerOp.toFixed(2)} us/op)`);
}

async function benchAsync(label: string, iterations: number, fn: (i: number) => Promise<void>): Promise<void> {
  const start = performance.now();
  for (let i = 0; i < iterations; i++) {
    await fn(i);
  }
  const totalMs = performance.now() - start;
  const usPerOp = (totalMs * 1000) / iterations;
  console.log(`${label.padEnd(38)} ${String(iterations).padStart(6)} ops in ${totalMs.toFixed(2).padStart(7)}ms (${usPerOp.toFixed(2)} us/op)`);
}

function measureDirBytes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += measureDirBytes(full);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

const heapBefore = process.memoryUsage().heapUsed;
const ws = createStudioWorkspace({ name: 'bench-ws', logLevel: 'error' });
await ws.start();

console.log('Valdevra Web Studio SDK (VWS) Comprehensive Benchmarks');
console.log('---------------------------------------------------------------------------');

await benchAsync('createStudioWorkspace + start', 100, async (i) => {
  const instance = createStudioWorkspace({ name: `ws-${i}`, logLevel: 'error' });
  await instance.start();
  await instance.dispose();
});

const benchConfigSchema = defineConfigSchema({
  schemaVersion: '1.0.0',
  defaults: {
    appName: 'valdevra-bench',
    port: 3000,
    apiKey: 'secret-value-1234',
  },
  fields: {
    appName: { type: 'string', required: true },
    port: { type: 'number', required: true },
    apiKey: { type: 'string', secret: true },
  },
});

benchSync('ConfigurationEngine init+serializeSafe', 2000, () => {
  const cfg = new ConfigurationEngine({
    category: 'project',
    environment: 'production',
    schema: benchConfigSchema,
    environmentOverrides: { production: { port: 8080 } },
  });
  cfg.getSnapshot();
  cfg.serializeSafe(0);
});

benchSync('ServiceRegistry.resolve', 10000, () => {
  ws.studio.resolve(STUDIO_LOGGER_TOKEN);
});

benchSync('AuthorizationEngine.evaluate', 10000, () => {
  ws.authorization.evaluate({
    principal: ws.systemPrincipal,
    scope: 'deployment',
    action: 'deploy',
  });
});

await benchAsync('SessionManager.verifySessionToken', 5000, async () => {
  const sess = ws.sessions.createSession({
    id: 'u_bench',
    displayName: 'Bench',
    kind: 'user',
    roles: ['developer'],
  });
  ws.sessions.verifySessionToken(sess.token);
  ws.sessions.revokeSession(sess.sessionId);
});

await benchAsync('EventBus.emit', 2000, async (i) => {
  await ws.events.emit('bench:tick', { i });
});

await benchAsync('createProject(api-service)', 200, async (i) => {
  await ws.createProject({ name: `Service ${i}`, blueprintId: 'api-service' });
});

const benchProj = await ws.createProject({ name: 'FS Bench App', blueprintId: 'api-service' });
const benchFs = ws.projects.getFilesystem(benchProj.project.id);
await benchAsync('ProjectFilesystem.writeText + read', 1000, async (i) => {
  await benchFs.writeText(`src/gen-${i % 20}.ts`, `export const v = ${i};`);
  await benchFs.readText(`src/gen-${i % 20}.ts`);
});

const heapAfter = process.memoryUsage().heapUsed;
const deltaMb = ((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2);
console.log('---------------------------------------------------------------------------');
console.log(`Memory delta (heapUsed): +${deltaMb} MB`);

const packagesRoot = path.resolve(process.cwd(), 'packages');
let totalJsBytes = 0;
console.log('\nCompiled Package Bundle Sizes (ESM .js under dist/):');
for (const entry of fs.readdirSync(packagesRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!entry.isDirectory()) continue;
  const manifest = JSON.parse(
    fs.readFileSync(path.join(packagesRoot, entry.name, 'package.json'), 'utf8'),
  ) as { name: string };
  const bytes = measureDirBytes(path.join(packagesRoot, entry.name, 'dist'));
  totalJsBytes += bytes;
  console.log(`  ${manifest.name.padEnd(36)} ${(bytes / 1024).toFixed(2).padStart(7)} KB`);
}
console.log(`Total compiled ESM footprint: ${(totalJsBytes / 1024).toFixed(2)} KB`);

await ws.dispose();
