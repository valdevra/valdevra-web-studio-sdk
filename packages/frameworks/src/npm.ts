import { parseSemVer, satisfiesRange } from '@valdevra/utilities';

export interface PackageManifestInput {
  readonly name: string;
  readonly version: string;
  readonly type?: string;
  readonly sideEffects?: boolean | readonly string[];
  readonly exports?: unknown;
  readonly main?: string;
  readonly engines?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

export interface NpmCompatibilityIssue {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
}

export interface NpmCompatibilityReport {
  readonly packageName: string;
  readonly esmReady: boolean;
  readonly treeShakeable: boolean;
  readonly compatible: boolean;
  readonly issues: readonly NpmCompatibilityIssue[];
}

export function inspectPackageCompatibility(
  manifest: PackageManifestInput,
  options: {
    readonly sdkNodeVersion?: string;
    readonly sdkVersion?: string;
    readonly requireSdkCompatiblePeer?: boolean;
  } = {},
): NpmCompatibilityReport {
  const issues: NpmCompatibilityIssue[] = [];
  const esmReady = manifest.type === 'module' || Boolean(manifest.exports);
  const treeShakeable = manifest.sideEffects === false || Array.isArray(manifest.sideEffects);

  if (!parseSemVer(manifest.version).ok) {
    issues.push({
      severity: 'error',
      code: 'INVALID_PACKAGE_SEMVER',
      message: `Package "${manifest.name}" version "${manifest.version}" is not valid SemVer.`,
    });
  }

  if (!esmReady) {
    issues.push({
      severity: 'warning',
      code: 'NOT_ESM_FIRST',
      message: `Package "${manifest.name}" lacks "type": "module" and conditional "exports".`,
    });
  }

  const nodeRange = manifest.engines?.['node'];
  if (nodeRange && options.sdkNodeVersion && !satisfiesRange(options.sdkNodeVersion, nodeRange)) {
    issues.push({
      severity: 'error',
      code: 'NODE_ENGINE_MISMATCH',
      message: `Node.js ${options.sdkNodeVersion} does not satisfy engines.node "${nodeRange}".`,
    });
  }

  for (const [dep, range] of Object.entries({
    ...manifest.dependencies,
    ...manifest.peerDependencies,
  })) {
    if (range === '*' || range === 'latest') {
      issues.push({
        severity: 'warning',
        code: 'UNPINNED_DEPENDENCY',
        message: `Dependency "${dep}" uses unpinned range "${range}".`,
      });
    }
  }

  if (options.requireSdkCompatiblePeer && options.sdkVersion && manifest.peerDependencies) {
    for (const [peer, range] of Object.entries(manifest.peerDependencies)) {
      if (peer.startsWith('@valdevra/') && !satisfiesRange(options.sdkVersion, range)) {
        issues.push({
          severity: 'error',
          code: 'SDK_PEER_MISMATCH',
          message: `SDK version ${options.sdkVersion} does not satisfy peerDependency "${peer}": "${range}".`,
        });
      }
    }
  }

  return {
    packageName: manifest.name,
    esmReady,
    treeShakeable,
    compatible: issues.every((i) => i.severity !== 'error'),
    issues,
  };
}
