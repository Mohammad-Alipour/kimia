import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractChangelogSection } from './verify-release-tag.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const changelog = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
const highlightsPath = path.join(root, 'docs/releases/whats-new', version + '.md');
const installedRelease = {
  version,
  notes: extractChangelogSection(changelog, version).replace(/^##[^\n]*\n/, '').trim(),
  highlights: fs.existsSync(highlightsPath) ? fs.readFileSync(highlightsPath, 'utf8').trim() : '',
};
fs.mkdirSync(path.join(root, 'dist/main'), { recursive: true });
fs.mkdirSync(path.join(root, 'dist/preload'), { recursive: true });
fs.mkdirSync(path.join(root, 'dist/gateway'), { recursive: true });

const aliasMap = {
  '@kimi-bot/protocol': path.join(root, 'packages/protocol/src/index.ts'),
  '@kimi-bot/core': path.join(root, 'packages/core/src/index.ts'),
  '@kimi-bot/storage': path.join(root, 'packages/storage/src/index.ts'),
  '@kimi-bot/kimi-adapter': path.join(root, 'packages/kimi-adapter/src/index.ts'),
  '@kimi-bot/tools': path.join(root, 'packages/tools/src/index.ts'),
};

// Self-heal esbuild native binary when package manager blocked postinstall scripts (npm 11 default).
try {
  const esbuildCheck = await import('esbuild');
  esbuildCheck.transformSync('const x: number = 1;', { loader: 'ts' });
} catch {
  const dirs = fs.readdirSync(path.join(root, 'node_modules')).filter((d) => d.startsWith('esbuild'));
  execFileSync(process.execPath, [path.join(root, 'node_modules/esbuild/install.js')], { stdio: 'inherit' });
  void dirs;
}

// Self-heal Electron binary when npm 11 blocked Electron's postinstall download.
const electronPkgDir = path.join(root, 'node_modules/electron');
const electronBinary = process.platform === 'darwin'
  ? path.join(electronPkgDir, 'dist/Electron.app/Contents/MacOS/Electron')
  : path.join(electronPkgDir, 'dist/electron');
if (fs.existsSync(path.join(electronPkgDir, 'install.js')) && !fs.existsSync(electronBinary)) {
  execFileSync(process.execPath, ['install.js'], { cwd: electronPkgDir, stdio: 'inherit' });
}

// Build native Swift PTY and Computer Use helpers when missing (source is in native/).
if (!fs.existsSync(path.join(root, 'resources/native/kb-pty')) || !fs.existsSync(path.join(root, 'resources/native/kb-cu-helper')) || !fs.existsSync(path.join(root, 'resources/native/kb-speech'))) {
  try {
    execFileSync('bash', [path.join(root, 'scripts/build-cu-helper.sh')], { stdio: 'inherit' });
  } catch (err) {
    console.warn('Warning: Swift native helpers were not built (Xcode CLT required for PTY/Computer Use):', String(err).slice(0, 200));
  }
}

const esmBanner = "import { createRequire as __kbCreateRequire } from 'node:module'; const require = __kbCreateRequire(import.meta.url);";

await Promise.all([
  esbuild({
    entryPoints: [path.join(root, 'apps/desktop/src/main/index.ts')],
    outfile: path.join(root, 'dist/main/index.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron', 'node:*'],
    banner: { js: esmBanner },
    alias: aliasMap,
    sourcemap: true,
    logLevel: 'warning',
  }),
  esbuild({
    entryPoints: [path.join(root, 'apps/desktop/src/preload/index.ts')],
    outfile: path.join(root, 'dist/preload/index.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    sourcemap: true,
    logLevel: 'warning',
  }),
  esbuild({
    entryPoints: [path.join(root, 'packages/core/src/gateway-stdio.ts')],
    outfile: path.join(root, 'dist/gateway/gateway.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node:*'],
    banner: { js: `#!/usr/bin/env node\n${esmBanner}` },
    logLevel: 'warning',
  }),
]);

await viteBuild({
  root: path.join(root, 'apps/desktop'),
  define: { __KIMIA_RELEASE__: JSON.stringify(installedRelease) },
  configFile: false,
  plugins: [react()],
  base: './',
  build: {
    outDir: path.join(root, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome130',
    sourcemap: true,
  },
  resolve: {
    alias: {
      '@kimi-bot/protocol': path.join(root, 'packages/protocol/src/index.ts'),
    },
  },
});

const iconPng = path.join(root, 'resources/icon.png');
if (fs.existsSync(iconPng)) {
  fs.copyFileSync(iconPng, path.join(root, 'dist/renderer/icon.png'));
}

console.log('Build complete: dist/main/index.mjs, dist/preload/index.cjs, dist/gateway/gateway.mjs, dist/renderer');
