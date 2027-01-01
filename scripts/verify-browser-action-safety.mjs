import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const electronBin = path.join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-bact-run-'));

let code = 0;
try {
  fs.writeFileSync(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'kb-browser-action-fixture', private: true, type: 'module', main: 'driver.mjs' }), 'utf8');
  await build({
    entryPoints: [path.join(root, 'test/helpers/browser-action-driver.ts')],
    outfile: path.join(tmpDir, 'driver.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron', 'node:*', 'original-fs'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: 'warning',
  });
  const out = execFileSync(electronBin, [tmpDir], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, KIMI_BOT_NO_LIVE_PROVIDER: '1', ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
  });
  process.stdout.write(out);
} catch (err) {
  if (err.stdout) process.stdout.write(String(err.stdout));
  if (err.stderr) process.stderr.write(String(err.stderr).slice(-3000));
  console.error('verify-browser-action-safety failed:', err?.message || String(err));
  code = err.status && typeof err.status === 'number' ? err.status : 1;
} finally {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
}
process.exit(code);
