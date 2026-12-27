import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cachedPath: string | null = null;

export async function ensureTestGatewayBuilt(): Promise<string> {
  if (cachedPath && fs.existsSync(cachedPath)) return cachedPath;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-gateway-test-'));
  const out = path.join(dir, 'gateway.mjs');
  await build({
    entryPoints: [path.resolve(process.cwd(), 'packages/core/src/gateway-stdio.ts')],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['node:*'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    logLevel: 'silent',
  });
  cachedPath = out;
  return out;
}
