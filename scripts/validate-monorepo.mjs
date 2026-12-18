import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const packagesDir = path.resolve(process.cwd(), 'packages');
const pkgFolders = fs
  .readdirSync(packagesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const manifests = new Map();
for (const folder of pkgFolders) {
  const pkgJsonPath = path.join(packagesDir, folder, 'package.json');
  const raw = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
  manifests.set(raw.name, { folder, pkgJsonPath, manifest: raw });
}

if (manifests.size !== 16) {
  throw new Error(`Expected 16 SDK workspace packages, found ${manifests.size}.`);
}

const rootManifest = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
);

const rootLicensePath = path.resolve(process.cwd(), 'LICENSE');
const rootLicense = fs.existsSync(rootLicensePath) ? fs.readFileSync(rootLicensePath, 'utf8') : null;
if (!rootLicense) {
  throw new Error('Root LICENSE file is missing.');
}
if (!rootManifest.repository?.url?.startsWith('git+https://')) {
  throw new Error(
    `Root package.json repository.url must use canonical "git+https://..." format (found "${rootManifest.repository?.url}").`,
  );
}
if (!rootManifest.author || typeof rootManifest.author !== 'string') {
  throw new Error('Root package.json must declare a non-empty "author" string.');
}

const EXPECTED_IDENTITY = {
  fullName: 'Valdevra Web Studio SDK',
  shortName: 'VWS',
  identifier: 'vws',
  packageName: '@valdevra/valdevra-web-studio-sdk',
  documentationName: 'VWS Documentation',
  sdkReference: 'VWS SDK',
  version: rootManifest.version,
};

const byFolder = new Map();
let exportEntryCount = 0;
for (const [pkgName, { folder, manifest }] of manifests) {
  byFolder.set(folder, { pkgName, manifest });
  if (manifest.version !== rootManifest.version) {
    throw new Error(
      `${pkgName} version (${manifest.version}) does not match root package.json version (${rootManifest.version}).`,
    );
  }
  if (manifest.type !== 'module') {
    throw new Error(`${pkgName} must declare "type": "module".`);
  }
  if (manifest.sideEffects !== false) {
    throw new Error(`${pkgName} must declare "sideEffects": false for tree-shaking.`);
  }
  if (!manifest.description || typeof manifest.description !== 'string') {
    throw new Error(`${pkgName} must declare a non-empty "description".`);
  }
  if (manifest.license !== rootManifest.license) {
    throw new Error(`${pkgName} license (${manifest.license}) must match root license (${rootManifest.license}).`);
  }
  if (manifest.author !== rootManifest.author) {
    throw new Error(`${pkgName} author (${manifest.author}) must match root author (${rootManifest.author}).`);
  }
  if (!manifest.homepage || typeof manifest.homepage !== 'string') {
    throw new Error(`${pkgName} must declare "homepage".`);
  }
  if (!manifest.bugs?.url || manifest.bugs.url !== rootManifest.bugs?.url) {
    throw new Error(`${pkgName} must declare "bugs.url" matching root package.json.`);
  }
  if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) {
    throw new Error(`${pkgName} must declare non-empty "keywords".`);
  }
  if (manifest.publishConfig?.access !== 'public') {
    throw new Error(`${pkgName} must declare "publishConfig": { "access": "public" }.`);
  }
  if (
    manifest.repository?.url !== rootManifest.repository?.url ||
    manifest.repository?.directory !== `packages/${folder}`
  ) {
    throw new Error(
      `${pkgName} must declare repository.url matching root and repository.directory="packages/${folder}".`,
    );
  }
  if (!manifest.engines?.node) {
    throw new Error(`${pkgName} must declare "engines.node".`);
  }
  if (
    !Array.isArray(manifest.files) ||
    !manifest.files.includes('dist') ||
    !manifest.files.includes('README.md') ||
    !manifest.files.includes('LICENSE')
  ) {
    throw new Error(`${pkgName} must include "dist", "README.md", and "LICENSE" in "files".`);
  }
  if (!manifest.main || !fs.existsSync(path.resolve(packagesDir, folder, manifest.main))) {
    throw new Error(`${pkgName} "main" target is missing: ${manifest.main}`);
  }
  if (!manifest.types || !fs.existsSync(path.resolve(packagesDir, folder, manifest.types))) {
    throw new Error(`${pkgName} "types" target is missing: ${manifest.types}`);
  }
  if (folder === 'sdk' && pkgName !== '@valdevra/valdevra-web-studio-sdk') {
    throw new Error(`packages/sdk must be named "@valdevra/valdevra-web-studio-sdk", found "${pkgName}".`);
  }
  const readmePath = path.join(packagesDir, folder, 'README.md');
  if (!fs.existsSync(readmePath)) {
    throw new Error(`${pkgName} is missing README.md.`);
  }
  const pkgLicensePath = path.join(packagesDir, folder, 'LICENSE');
  if (!fs.existsSync(pkgLicensePath) || fs.readFileSync(pkgLicensePath, 'utf8') !== rootLicense) {
    throw new Error(`${pkgName} LICENSE is missing or out of sync with root LICENSE (run npm run build:packages).`);
  }
  for (const [dep, range] of Object.entries(manifest.dependencies ?? {})) {
    if (!dep.startsWith('@valdevra/')) {
      throw new Error(`${pkgName} must remain free of third-party runtime dependencies (found "${dep}").`);
    }
    if (range !== 'workspace:*') {
      throw new Error(`${pkgName} workspace dependency "${dep}" must use "workspace:*" (found "${range}").`);
    }
  }

  const exportsMap = manifest.exports ?? {};
  for (const [subpath, target] of Object.entries(exportsMap)) {
    exportEntryCount += 1;
    if (typeof target !== 'object' || target === null || !target.import || !target.types) {
      throw new Error(`${pkgName} export "${subpath}" must define both "import" and "types".`);
    }
    const keys = Object.keys(target);
    if (keys[0] !== 'types') {
      throw new Error(`${pkgName} export "${subpath}" must list "types" before other conditions.`);
    }
    if (target.default !== undefined && (!target.default.startsWith('./dist/') || target.default.endsWith('.ts'))) {
      throw new Error(
        `${pkgName} export "${subpath}" "default" must point to a compiled ./dist/*.js file (found "${target.default}").`,
      );
    }
    const importFile = path.resolve(packagesDir, folder, target.import);
    const typesFile = path.resolve(packagesDir, folder, target.types);
    if (!fs.existsSync(importFile)) {
      throw new Error(`${pkgName} export "${subpath}" missing compiled JS: ${target.import}`);
    }
    if (!fs.existsSync(typesFile)) {
      throw new Error(`${pkgName} export "${subpath}" missing compiled .d.ts: ${target.types}`);
    }
    const loaded = await import(pathToFileURL(importFile).href);
    if (folder === 'sdk' && subpath === '.') {
      const id = loaded.VWS_IDENTITY;
      if (!id || !Object.isFrozen(id)) {
        throw new Error('VWS_IDENTITY export must be a frozen object.');
      }
      for (const [field, expected] of Object.entries(EXPECTED_IDENTITY)) {
        if (id[field] !== expected) {
          throw new Error(`VWS_IDENTITY.${field} expected "${expected}", found "${id[field]}".`);
        }
      }
    }
  }
}

// Programmatic topological cycle detection across internal @valdevra/* edges
const visitState = new Map();
function dfsCycleCheck(pkgName, stack = []) {
  const state = visitState.get(pkgName);
  if (state === 'visiting') {
    throw new Error(`Circular dependency detected: ${[...stack, pkgName].join(' -> ')}`);
  }
  if (state === 'visited') return;

  visitState.set(pkgName, 'visiting');
  const entry = manifests.get(pkgName);
  const deps = Object.keys(entry?.manifest.dependencies ?? {}).filter((d) =>
    d.startsWith('@valdevra/'),
  );
  for (const dep of deps) {
    if (!manifests.has(dep)) {
      throw new Error(`${pkgName} depends on unknown workspace package "${dep}".`);
    }
    dfsCycleCheck(dep, [...stack, pkgName]);
  }
  visitState.set(pkgName, 'visited');
}

for (const pkgName of manifests.keys()) {
  dfsCycleCheck(pkgName);
}

// Verify every package tsconfig.json references exactly its internal @valdevra/* dependencies
for (const [pkgName, { folder, manifest }] of manifests) {
  const pkgDir = path.join(packagesDir, folder);
  const tsconfigPath = path.join(pkgDir, 'tsconfig.json');
  const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf8'));
  const expectedRefs = new Set(
    Object.keys(manifest.dependencies ?? {})
      .filter((d) => d.startsWith('@valdevra/'))
      .map((d) => path.resolve(packagesDir, manifests.get(d).folder)),
  );
  const actualRefs = new Set(
    (tsconfig.references ?? []).map((ref) => path.resolve(pkgDir, ref.path)),
  );
  for (const expected of expectedRefs) {
    if (!actualRefs.has(expected)) {
      throw new Error(
        `${pkgName} tsconfig.json is missing project reference to ${path.relative(pkgDir, expected)}.`,
      );
    }
  }
  for (const actual of actualRefs) {
    if (!expectedRefs.has(actual)) {
      throw new Error(
        `${pkgName} tsconfig.json has extra project reference to ${path.relative(pkgDir, actual)} not declared in dependencies.`,
      );
    }
  }
}

// Verify root tsconfig.packages.json references every workspace package folder
const rootTsPackagesPath = path.resolve(process.cwd(), 'tsconfig.packages.json');
const rootTsPackages = JSON.parse(fs.readFileSync(rootTsPackagesPath, 'utf8'));
const rootRefDirs = new Set(
  (rootTsPackages.references ?? []).map((ref) => path.resolve(process.cwd(), ref.path)),
);
for (const folder of pkgFolders) {
  const expectedDir = path.join(packagesDir, folder);
  if (!rootRefDirs.has(expectedDir)) {
    throw new Error(`tsconfig.packages.json is missing project reference to packages/${folder}.`);
  }
}

// Enforce web-only SDK guarantee: no compiled JS module may import node:* or bare Node builtins
// except the explicitly isolated Node adapter packages/infrastructure/dist/node.js.
const allowedNodeFiles = new Set([
  path.resolve(packagesDir, 'infrastructure', 'dist', 'node.js'),
]);
const nodeBuiltinModules = [
  ...new Set(
    builtinModules
      .map((name) => name.replace(/^node:/, ''))
      .filter((name) => !name.startsWith('_')),
  ),
]
  .sort()
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const nodeImportPattern = new RegExp(
  `(?:from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)['"](?:node:|(?:${nodeBuiltinModules})(?:\\/[\\w-]+)?['"])`,
);

function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

const forbiddenNodeImports = [];
let scannedJsCount = 0;
for (const folder of pkgFolders) {
  const distDir = path.join(packagesDir, folder, 'dist');
  for (const jsFile of walkJsFiles(distDir)) {
    if (allowedNodeFiles.has(jsFile)) continue;
    scannedJsCount += 1;
    const source = fs.readFileSync(jsFile, 'utf8');
    if (nodeImportPattern.test(source)) {
      forbiddenNodeImports.push(path.relative(process.cwd(), jsFile));
    }
  }
}

if (forbiddenNodeImports.length > 0) {
  throw new Error(
    `Web-only SDK violation: unexpected Node builtin import found in:\n  - ${forbiddenNodeImports.join('\n  - ')}`,
  );
}

// Enforce declared @valdevra/* dependency parity and normalized .d.ts relative specifiers
function walkBySuffix(dir, suffix, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkBySuffix(full, suffix, out);
    else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

const stmtSpecRe = /^\s*(?:import|export)\s+(?:[^;'"]*\bfrom\s+)?['"]([^'"]+)['"]/gm;
const inlineSpecRe = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const rawDtsTsRe = /^\s*(?:import|export)\s+(?:[^;'"]*\bfrom\s+)?['"](\.\.?\/[^'"]+?)(?<!\.d)\.(?:m|c)?ts['"]/gm;
const rawInlineTsRe = /\bimport\(\s*['"](\.\.?\/[^'"]+?)(?<!\.d)\.(?:m|c)?ts['"]\s*\)/g;

for (const [pkgName, { folder, manifest }] of manifests) {
  const declared = new Set(Object.keys(manifest.dependencies ?? {}));
  const distDir = path.join(packagesDir, folder, 'dist');
  for (const suffix of ['.js', '.d.ts']) {
    for (const file of walkBySuffix(distDir, suffix)) {
      const content = fs.readFileSync(file, 'utf8');
      const rel = path.relative(process.cwd(), file);
      if (suffix === '.d.ts') {
        for (const tsRe of [rawDtsTsRe, rawInlineTsRe]) {
          const rawMatch = tsRe.exec(content);
          tsRe.lastIndex = 0;
          if (rawMatch) {
            throw new Error(`${rel} contains unnormalized relative TypeScript import specifier "${rawMatch[1]}.ts".`);
          }
        }
      }
      const specs = [
        ...[...content.matchAll(stmtSpecRe)].map((m) => m[1]),
        ...[...content.matchAll(inlineSpecRe)].map((m) => m[1]),
      ];
      for (const spec of specs) {
        if (!spec || !spec.startsWith('@valdevra/')) continue;
        const parts = spec.split('/');
        const depPkg = `${parts[0]}/${parts[1]}`;
        if (depPkg !== pkgName && !declared.has(depPkg)) {
          throw new Error(`${rel} imports undeclared workspace dependency "${depPkg}" via "${spec}".`);
        }
        const subpath = parts.length > 2 ? `./${parts.slice(2).join('/')}` : '.';
        const target = manifests.get(depPkg);
        if (target && !(subpath in (target.manifest.exports ?? {}))) {
          throw new Error(`${rel} imports unexported subpath "${spec}" from ${depPkg}.`);
        }
      }
    }
  }
}

// Verify .github/workflows/release.yml publish ORDER matches all 16 packages in topological order
const releaseWorkflowPath = path.resolve(process.cwd(), '.github', 'workflows', 'release.yml');
if (fs.existsSync(releaseWorkflowPath)) {
  const releaseYml = fs.readFileSync(releaseWorkflowPath, 'utf8');
  const orderMatch = releaseYml.match(/ORDER=\(([\s\S]*?)\)/);
  if (!orderMatch) {
    throw new Error('.github/workflows/release.yml is missing ORDER=(...) publish sequence.');
  }
  const order = orderMatch[1].trim().split(/\s+/);
  const seen = new Set();
  for (const folder of order) {
    const entry = byFolder.get(folder);
    if (!entry) {
      throw new Error(`.github/workflows/release.yml ORDER references unknown package folder "${folder}".`);
    }
    if (seen.has(folder)) {
      throw new Error(`.github/workflows/release.yml ORDER lists "${folder}" more than once.`);
    }
    for (const dep of Object.keys(entry.manifest.dependencies ?? {})) {
      const depFolder = manifests.get(dep)?.folder;
      if (depFolder && !seen.has(depFolder)) {
        throw new Error(
          `.github/workflows/release.yml ORDER violation: "${folder}" depends on "${depFolder}" (${dep}) listed after it.`,
        );
      }
    }
    seen.add(folder);
  }
  for (const folder of pkgFolders) {
    if (!seen.has(folder)) {
      throw new Error(`.github/workflows/release.yml ORDER is missing package folder "${folder}".`);
    }
  }
}

// Verify examples import published package specifiers rather than relative ../packages/ paths
const examplesDir = path.resolve(process.cwd(), 'examples');
if (fs.existsSync(examplesDir)) {
  for (const entry of fs.readdirSync(examplesDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const content = fs.readFileSync(path.join(examplesDir, entry.name), 'utf8');
    if (/(?:from|import)\s+['"]\.\.\/packages\//.test(content)) {
      throw new Error(
        `examples/${entry.name} imports from a relative ../packages/ path instead of @valdevra/valdevra-web-studio-sdk.`,
      );
    }
  }
}

console.log(
  `Validated ${manifests.size} VWS SDK packages (v${rootManifest.version}), ${exportEntryCount} ESM/type exports, LICENSE & publish metadata, declared workspace deps, normalized .d.ts specifiers, ${scannedJsCount} browser-safe JS modules (0 unintended Node builtin imports), release publish order, example imports, 16 tsconfig reference sets, and 0 circular dependencies.`,
);
