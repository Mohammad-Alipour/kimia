import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const arch = (args.includes('--arch') ? args[args.indexOf('--arch') + 1] : '') || '';
if (!['arm64', 'x64'].includes(arch)) {
  console.error('Usage: node scripts/verify-package-arch.mjs --arch arm64|x64');
  process.exit(1);
}
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const releaseDir = path.join(root, 'release');
const expectedLipoArch = arch === 'arm64' ? 'arm64' : 'x86_64';

const dmgPath = path.join(releaseDir, `Kimia-${JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version}-${arch}.dmg`);
const zipPath = dmgPath.replace(/\.dmg$/, '.zip');
if (!fs.existsSync(dmgPath) || !fs.existsSync(zipPath)) {
  console.error(`Missing DMG or ZIP for ${arch}: ${dmgPath}`);
  process.exit(1);
}

const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), `kimia-verify-${arch}-`));
try {
  execFileSync('hdiutil', ['attach', dmgPath, '-nobrowse', '-readonly', '-mountpoint', mountPoint], { stdio: 'pipe' });
  const app = path.join(mountPoint, 'Kimia.app');
  if (!fs.existsSync(app)) throw new Error('Kimia.app missing in DMG');
  if (!fs.lstatSync(path.join(mountPoint, 'Applications')).isSymbolicLink()) throw new Error('Applications symlink missing in DMG');

  const infoPlist = path.join(app, 'Contents', 'Info.plist');
  const bundleId = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', infoPlist], { encoding: 'utf8' }).trim();
  if (bundleId !== 'ai.kimibot.desktop') throw new Error(`Unexpected bundle id ${bundleId}`);

  const binArchs = execFileSync('lipo', ['-archs', path.join(app, 'Contents/MacOS/Kimia')], { encoding: 'utf8' }).trim().split(/\s+/);
  if (binArchs.length !== 1 || binArchs[0] !== expectedLipoArch) throw new Error(`Main binary arch mismatch for ${arch}: got ${binArchs.join(',')} expected ${expectedLipoArch}`);

  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'pipe' });

  if (!fs.existsSync(path.join(app, 'Contents', 'Resources', 'icon.icns'))) throw new Error('icon.icns missing in bundle');
  for (const stale of ['app-update.yml', 'latest-mac.yml']) {
    if (fs.existsSync(path.join(app, 'Contents', 'Resources', stale))) throw new Error(`Stale updater metadata file found in bundle: ${stale}`);
  }
  for (const helper of ['kb-pty', 'kb-cu-helper', 'kb-speech']) {
    const hp = path.join(app, 'Contents', 'Resources', 'native', helper);
    if (!fs.existsSync(hp)) throw new Error(`Missing native helper ${helper}`);
    const ha = execFileSync('lipo', ['-archs', hp], { encoding: 'utf8' }).trim();
    if (!ha.split(/\s+/).includes(expectedLipoArch)) throw new Error(`Helper ${helper} lacks ${expectedLipoArch}: got ${ha}`);
  }

  console.log(`Package verification PASS (${arch}): DMG + ZIP exist, main binary arch=${binArchs.join(',')}, helpers support ${expectedLipoArch}, ad-hoc codesign --deep --strict valid, bundle id=${bundleId}`);
} finally {
  try { execFileSync('hdiutil', ['detach', mountPoint, '-quiet'], { stdio: 'ignore' }); } catch { /* ignore */ }
  try { fs.rmSync(mountPoint, { recursive: true, force: true }); } catch { /* ignore */ }
}
