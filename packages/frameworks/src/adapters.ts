import type {
  FrameworkAdapter,
  FrameworkBuildPlan,
  FrameworkCompatibilityReport,
  FrameworkDetectionInput,
  FrameworkDetectionResult,
} from './contracts.ts';

function readDependencyVersion(
  input: FrameworkDetectionInput,
  pkgName: string,
): string | undefined {
  const deps = { ...input.packageJson?.dependencies, ...input.packageJson?.devDependencies };
  const raw = Object.prototype.hasOwnProperty.call(deps, pkgName) ? deps[pkgName] : undefined;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export class ReactViteAdapter implements FrameworkAdapter {
  public readonly id = 'react-vite';
  public readonly displayName = 'React + Vite';
  public readonly availability = 'ready' as const;
  public readonly statusReason = 'Active SPA + TypeScript Vite adapter.';
  public readonly capabilities = {
    ssr: false,
    spa: true,
    apiRoutes: false,
    bundler: 'vite',
    targetRuntimes: ['browser'] as const,
  };

  public detect(input: FrameworkDetectionInput): FrameworkDetectionResult {
    const deps = { ...input.packageJson?.dependencies, ...input.packageJson?.devDependencies };
    const hasReact = Boolean(deps['react']);
    const hasVite = Boolean(deps['vite']);
    const hasViteConfig = input.files.some((f) => /^vite\.config\.(ts|js|mjs)$/.test(f));
    if (hasReact && (hasVite || hasViteConfig)) {
      return { matched: true, confidence: 0.95, reason: 'Detected React and Vite configuration.' };
    }
    if (hasReact) {
      return { matched: true, confidence: 0.65, reason: 'Detected React dependency.' };
    }
    return { matched: false, confidence: 0, reason: 'React/Vite markers not present.' };
  }

  public detectVersion(input: FrameworkDetectionInput): string | undefined {
    return readDependencyVersion(input, 'react');
  }

  public checkCompatibility(input: FrameworkDetectionInput): FrameworkCompatibilityReport {
    const reactVer = readDependencyVersion(input, 'react');
    const viteVer = readDependencyVersion(input, 'vite');
    const issues: string[] = [];
    if (!reactVer) issues.push('Missing "react" dependency in package.json.');
    if (!viteVer) issues.push('Missing "vite" dependency; SPA dev/build commands rely on Vite.');
    return {
      adapterId: this.id,
      compatible: issues.length === 0,
      ...(reactVer ? { detectedVersion: reactVer } : {}),
      issues,
    };
  }

  public planBuild(_projectName: string): FrameworkBuildPlan {
    return {
      adapterId: this.id,
      outputDir: 'dist',
      buildCommand: 'vite build',
      devCommand: 'vite --port 3000',
      testCommand: 'tsx --test',
      entryPoints: ['index.html', 'src/main.tsx'],
    };
  }

  public getStarterFiles(projectName: string): Readonly<Record<string, string>> {
    return {
      'src/main.tsx': `import { StrictMode } from 'react';\nimport { createRoot } from 'react-dom/client';\n\ncreateRoot(document.getElementById('root')!).render(\n  <StrictMode><main>{${JSON.stringify(projectName)}}</main></StrictMode>,\n);\n`,
      'vite.config.ts': `import { defineConfig } from 'vite';\nexport default defineConfig({ server: { port: 3000 } });\n`,
    };
  }
}

export class NextJsAdapter implements FrameworkAdapter {
  public readonly id = 'nextjs';
  public readonly displayName = 'Next.js App Router';
  public readonly availability = 'ready' as const;
  public readonly statusReason = 'Active SSR/App Router adapter.';
  public readonly capabilities = {
    ssr: true,
    spa: false,
    apiRoutes: true,
    bundler: 'next-turbopack',
    targetRuntimes: ['node', 'browser', 'edge'] as const,
  };

  public detect(input: FrameworkDetectionInput): FrameworkDetectionResult {
    const deps = { ...input.packageJson?.dependencies, ...input.packageJson?.devDependencies };
    const hasNext = Boolean(deps['next']);
    const hasConfig = input.files.some((f) => /^next\.config\.(ts|mjs|js)$/.test(f));
    if (hasNext || hasConfig) {
      return { matched: true, confidence: 0.96, reason: 'Detected Next.js package or config.' };
    }
    return { matched: false, confidence: 0, reason: 'Next.js markers not present.' };
  }

  public detectVersion(input: FrameworkDetectionInput): string | undefined {
    return readDependencyVersion(input, 'next');
  }

  public checkCompatibility(input: FrameworkDetectionInput): FrameworkCompatibilityReport {
    const nextVer = readDependencyVersion(input, 'next');
    const issues: string[] = [];
    if (!nextVer) issues.push('Missing "next" dependency in package.json.');
    return {
      adapterId: this.id,
      compatible: issues.length === 0,
      ...(nextVer ? { detectedVersion: nextVer } : {}),
      issues,
    };
  }

  public planBuild(_projectName: string): FrameworkBuildPlan {
    return {
      adapterId: this.id,
      outputDir: '.next',
      buildCommand: 'next build',
      devCommand: 'next dev -p 3000',
      testCommand: 'tsx --test',
      entryPoints: ['app/layout.tsx', 'app/page.tsx'],
    };
  }

  public getStarterFiles(projectName: string): Readonly<Record<string, string>> {
    return {
      'app/page.tsx': `export default function Page() {\n  return <main>{${JSON.stringify(projectName)}}</main>;\n}\n`,
    };
  }
}

export class NodeJsAdapter implements FrameworkAdapter {
  public readonly id = 'nodejs';
  public readonly displayName = 'Node.js ESM Service';
  public readonly availability = 'ready' as const;
  public readonly statusReason = 'Active TypeScript/ESM Node.js backend adapter.';
  public readonly capabilities = {
    ssr: false,
    spa: false,
    apiRoutes: true,
    bundler: 'tsc',
    targetRuntimes: ['node'] as const,
  };

  public detect(input: FrameworkDetectionInput): FrameworkDetectionResult {
    const hasServerFile = input.files.some((f) => /^(src\/)?(server|index)\.(ts|mts|js)$/.test(f));
    const deps = { ...input.packageJson?.dependencies, ...input.packageJson?.devDependencies };
    const isWeb = Boolean(deps['react'] || deps['next'] || deps['vue']);
    if (hasServerFile && !isWeb) {
      return { matched: true, confidence: 0.85, reason: 'Detected Node.js entry file without web UI dependencies.' };
    }
    return { matched: false, confidence: 0, reason: 'Node.js service markers not matched.' };
  }

  public detectVersion(input: FrameworkDetectionInput): string | undefined {
    return readDependencyVersion(input, 'typescript') ?? 'esm-node';
  }

  public checkCompatibility(input: FrameworkDetectionInput): FrameworkCompatibilityReport {
    const hasEntry = input.files.some((f) => /^(src\/)?(server|index)\.(ts|mts|js)$/.test(f));
    const issues: string[] = [];
    if (!hasEntry) {
      issues.push('No server entrypoint (src/server.ts or index.ts) found in workspace files.');
    }
    const ver = this.detectVersion(input);
    return {
      adapterId: this.id,
      compatible: issues.length === 0,
      ...(ver ? { detectedVersion: ver } : {}),
      issues,
    };
  }

  public planBuild(_projectName: string): FrameworkBuildPlan {
    return {
      adapterId: this.id,
      outputDir: 'dist',
      buildCommand: 'tsc -p tsconfig.json',
      devCommand: 'tsx src/server.ts',
      testCommand: 'node --test',
      entryPoints: ['src/server.ts'],
    };
  }

  public getStarterFiles(projectName: string): Readonly<Record<string, string>> {
    return {
      'src/server.ts': `export function startServer() {\n  return { service: ${JSON.stringify(projectName)}, status: 'listening' };\n}\n`,
    };
  }
}
