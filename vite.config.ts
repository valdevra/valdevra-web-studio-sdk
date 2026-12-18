import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import { fileURLToPath } from 'node:url';
import path from 'path';
import {defineConfig} from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: [
        {
          find: /^@valdevra\/valdevra-web-studio-sdk\/(.+)$/,
          replacement: path.resolve(__dirname, 'packages/sdk/src/subpaths/$1.ts'),
        },
        {
          find: /^@valdevra\/utilities\/(.+)$/,
          replacement: path.resolve(__dirname, 'packages/utilities/src/$1.ts'),
        },
        {
          find: /^@valdevra\/core\/(.+)$/,
          replacement: path.resolve(__dirname, 'packages/core/src/$1.ts'),
        },
        {
          find: /^@valdevra\/configuration\/(.+)$/,
          replacement: path.resolve(__dirname, 'packages/configuration/src/$1.ts'),
        },
        {
          find: /^@valdevra\/ai\/(.+)$/,
          replacement: path.resolve(__dirname, 'packages/ai/src/$1.ts'),
        },
        {
          find: '@valdevra/frameworks/languages',
          replacement: path.resolve(__dirname, 'packages/frameworks/src/universal.ts'),
        },
        { find: '@', replacement: path.resolve(__dirname, '.') },
        { find: '@valdevra/types', replacement: path.resolve(__dirname, 'packages/types/src/index.ts') },
        { find: '@valdevra/utilities', replacement: path.resolve(__dirname, 'packages/utilities/src/index.ts') },
        { find: '@valdevra/core', replacement: path.resolve(__dirname, 'packages/core/src/index.ts') },
        { find: '@valdevra/configuration', replacement: path.resolve(__dirname, 'packages/configuration/src/index.ts') },
        { find: '@valdevra/security', replacement: path.resolve(__dirname, 'packages/security/src/index.ts') },
        { find: '@valdevra/authentication', replacement: path.resolve(__dirname, 'packages/authentication/src/index.ts') },
        { find: '@valdevra/api', replacement: path.resolve(__dirname, 'packages/api/src/index.ts') },
        { find: '@valdevra/events', replacement: path.resolve(__dirname, 'packages/events/src/index.ts') },
        { find: '@valdevra/infrastructure', replacement: path.resolve(__dirname, 'packages/infrastructure/src/index.ts') },
        { find: '@valdevra/projects', replacement: path.resolve(__dirname, 'packages/projects/src/index.ts') },
        { find: '@valdevra/frameworks', replacement: path.resolve(__dirname, 'packages/frameworks/src/index.ts') },
        { find: '@valdevra/generator', replacement: path.resolve(__dirname, 'packages/generator/src/index.ts') },
        { find: '@valdevra/execution', replacement: path.resolve(__dirname, 'packages/execution/src/index.ts') },
        { find: '@valdevra/ai', replacement: path.resolve(__dirname, 'packages/ai/src/index.ts') },
        { find: '@valdevra/workflows', replacement: path.resolve(__dirname, 'packages/workflows/src/index.ts') },
        { find: '@valdevra/valdevra-web-studio-sdk', replacement: path.resolve(__dirname, 'packages/sdk/src/index.ts') },
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
