import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const packages = [
  'types',
  'utilities',
  'core',
  'configuration',
  'security',
  'authentication',
  'api',
  'events',
  'infrastructure',
  'projects',
  'frameworks',
  'generator',
  'execution',
  'ai',
  'workflows',
  'sdk',
];

const rootDir = process.cwd();
const needsForce = packages.some((pkg) => {
  const js = path.resolve(rootDir, 'packages', pkg, 'dist', 'index.js');
  const dts = path.resolve(rootDir, 'packages', pkg, 'dist', 'index.d.ts');
  return !fs.existsSync(js) || !fs.existsSync(dts);
});

const tscArgs = ['-b', 'tsconfig.packages.json', ...(needsForce ? ['--force'] : [])];
const tscScript = path.resolve(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
console.log(
  `Building all ${packages.length} Valdevra Web Studio SDK (VWS) packages via TypeScript project references${needsForce ? ' (--force)' : ''}...`,
);
if (fs.existsSync(tscScript)) {
  execFileSync(process.execPath, [tscScript, ...tscArgs], { cwd: rootDir, stdio: 'inherit' });
} else {
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npxCmd, ['tsc', ...tscArgs], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

function walkFiles(dir, suffix, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, suffix, out);
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      out.push(full);
    }
  }
  return out;
}

const fromTsRe = /(^\s*(?:import|export)\s+[^;'"]*\bfrom\s+['"])(\.\.?\/[^'"]+?)(?<!\.d)\.(m|c)?ts(['"])/gm;
const sideEffectTsRe = /(^\s*import\s+['"])(\.\.?\/[^'"]+?)(?<!\.d)\.(m|c)?ts(['"])/gm;
const dynamicImportTsRe = /(\bimport\(\s*['"])(\.\.?\/[^'"]+?)(?<!\.d)\.(m|c)?ts(['"]\s*\))/g;

let rewrittenSpecs = 0;
const rootLicensePath = path.resolve(rootDir, 'LICENSE');
const rootLicense = fs.existsSync(rootLicensePath) ? fs.readFileSync(rootLicensePath, 'utf8') : null;

for (const pkg of packages) {
  const pkgDir = path.resolve(rootDir, 'packages', pkg);
  const distDir = path.join(pkgDir, 'dist');
  const entry = path.join(distDir, 'index.js');
  const dts = path.join(distDir, 'index.d.ts');
  if (!fs.existsSync(entry) || !fs.existsSync(dts)) {
    throw new Error(`Missing build artifacts for packages/${pkg}`);
  }

  for (const dtsFile of walkFiles(distDir, '.d.ts')) {
    const original = fs.readFileSync(dtsFile, 'utf8');
    let updated = original;
    for (const re of [fromTsRe, sideEffectTsRe, dynamicImportTsRe]) {
      updated = updated.replace(re, (_, prefix, base, flavor = '', suffix) => {
        rewrittenSpecs += 1;
        return `${prefix}${base}.${flavor}js${suffix}`;
      });
    }
    if (updated !== original) {
      fs.writeFileSync(dtsFile, updated, 'utf8');
    }
  }

  if (rootLicense !== null) {
    const pkgLicensePath = path.join(pkgDir, 'LICENSE');
    if (!fs.existsSync(pkgLicensePath) || fs.readFileSync(pkgLicensePath, 'utf8') !== rootLicense) {
      fs.writeFileSync(pkgLicensePath, rootLicense, 'utf8');
    }
  }
}

console.log(
  `All ${packages.length} SDK packages built cleanly (ESM + .d.ts${rewrittenSpecs > 0 ? `, normalized ${rewrittenSpecs} .d.ts relative specifiers` : ''}).`,
);
