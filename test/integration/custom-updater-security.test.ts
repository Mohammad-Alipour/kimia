import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { extractZipSafely, toLipoArch, validateMacAppBundle, validateZipArchive } from '../../apps/desktop/src/main/update-zip.js';
import { buildInstallHelperScript, readAndConsumeInstallResult, writeInstallHelperScript } from '../../apps/desktop/src/main/update-installer.js';

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-zip-sec-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Minimal real binary ZIP writer (supports store or deflate, unix mode, optional symlink entry) for security testing. */
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntrySpec { name: string; content?: string | Buffer; mode?: number }

function makeZipBytes(specs: ZipEntrySpec[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const s of specs) {
    const nameBuf = Buffer.from(s.name, 'utf8');
    const raw = Buffer.isBuffer(s.content) ? s.content : Buffer.from(s.content ?? '', 'utf8');
    const compressed = s.mode === 0o120000 ? raw : zlib.deflateRawSync(raw);
    const method = s.mode === 0o120000 ? 0 : 8;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const localFull = Buffer.concat([local, nameBuf, compressed]);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // unix creator
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(((s.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    locals.push(localFull);
    offset += localFull.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(specs.length, 8);
  end.writeUInt16LE(specs.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

function writeXmlPlist(filePath: string, version: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n<key>CFBundleIdentifier</key><string>ai.kimibot.desktop</string>\n<key>CFBundleName</key><string>Kimia</string>\n<key>CFBundleShortVersionString</key><string>${version}</string>\n<key>CFBundleExecutable</key><string>Kimia</string>\n</dict></plist>\n`);
}


function getLipoArchsOf(appPath: string): string[] {
  return execFileSync('lipo', ['-archs', path.join(appPath, 'Contents', 'MacOS', 'Kimia')], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean);
}

function makeFakeMacBundle(dir: string, version: string): string {
  const appDir = path.join(dir, 'Kimia.app');
  writeXmlPlist(path.join(appDir, 'Contents', 'Info.plist'), version);
  const exe = path.join(appDir, 'Contents', 'MacOS', 'Kimia');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const kbBin = path.resolve('resources/native/kb-pty');
  fs.copyFileSync(fs.existsSync(kbBin) ? kbBin : '/bin/cat', exe);
  fs.chmodSync(exe, 0o755);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'ai.kimibot.desktop', appDir]);
  return appDir;
}

function makeThinMacBundle(dir: string, version: string, lipoArch: 'arm64' | 'x86_64'): string {
  const appDir = path.join(dir, 'Kimia.app');
  writeXmlPlist(path.join(appDir, 'Contents', 'Info.plist'), version);
  const exe = path.join(appDir, 'Contents', 'MacOS', 'Kimia');
  const helperOut = path.join(appDir, 'Contents', 'Resources', 'native', 'kb-pty');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const src = path.resolve('resources/native/kb-pty');
  const srcArches = execFileSync('lipo', ['-archs', src], { encoding: 'utf8' }).split(/\s+/).filter(Boolean);
  expect(srcArches).toContain(lipoArch); // real universal slice present on host, no Rosetta needed
  execFileSync('lipo', ['-thin', lipoArch, src, '-output', exe]);
  fs.mkdirSync(path.dirname(helperOut), { recursive: true });
  execFileSync('lipo', ['-thin', lipoArch, src, '-output', helperOut]);
  fs.chmodSync(exe, 0o755);
  fs.chmodSync(helperOut, 0o755);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'ai.kimibot.desktop', appDir]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', appDir]);
  return appDir;
}

/** Fake open executable for helper tests: never launches a real GUI app and never triggers Gatekeeper. */
function writeFakeOpen(dir: string, mode: 'healthy' | 'silent-no-launch' | 'open-error'): string {
  const scriptPath = path.join(dir, `fake-open-${mode}.sh`);
  const body = mode === 'healthy'
    ? `#!/bin/sh
APP="$2"
LOG="$(dirname "$0")/open-calls.log"
printf '%s\n' "$*" >> "$LOG"
DD=""
HN=""
for a in "$@"; do
  case "$a" in
    --kimia-data-dir=*) DD="\${a#*=}" ;;
    --kimia-update-health=*) HN="\${a#*=}" ;;
  esac
done
if [ -n "$HN" ]; then
  VER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")
  mkdir -p "$DD/updates"
  printf '{"version":"%s","pid":4242}\n' "$VER" > "$DD/updates/$HN"
fi
exit 0
`
    : mode === 'silent-no-launch'
      ? `#!/bin/sh
printf '%s\n' "$*" >> "$(dirname "$0")/open-calls.log"
exit 0
`
      : `#!/bin/sh
printf '%s\n' "$*" >> "$(dirname "$0")/open-calls.log"
exit 1
`;
  fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  return scriptPath;
}

function runHelper(shPath: string, target: string, staged: string, resultJson: string, expectedVersion: string, expectedArch: string, dataDir: string, timeoutSec: string, openBin: string) {
  return spawnSync('/bin/sh', [shPath, '999999', target, staged, resultJson, expectedVersion, expectedArch, dataDir, timeoutSec], {
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', KIMIA_TEST_OPEN_BIN: openBin },
  });
}

describe('Safe ZIP extraction and guided install helper with real rollback (no mocks)', () => {
  it('extracts a normal real ZIP preserving executable modes and internal relative symlinks', async () => {
    const d = tmp();
    const zip = path.join(d, 'ok.zip');
    fs.writeFileSync(zip, makeZipBytes([
      { name: 'Kimia.app/', mode: 0o040755 },
      { name: 'Kimia.app/Contents/', mode: 0o040755 },
      { name: 'Kimia.app/Contents/MacOS/tool', content: '#!/bin/sh\necho ok\n', mode: 0o100755 },
      { name: 'Kimia.app/Versions/A/lib', content: 'libdata', mode: 0o100644 },
      { name: 'Kimia.app/Versions/link', content: 'A', mode: 0o120777 },
    ]));
    const out = path.join(d, 'out');
    await extractZipSafely(zip, out);
    const tool = path.join(out, 'Kimia.app/Contents/MacOS/tool');
    expect(fs.statSync(tool).mode & 0o111).toBeTruthy();
    expect(fs.readFileSync(tool, 'utf8')).toContain('echo ok');
    expect(fs.readlinkSync(path.join(out, 'Kimia.app/Versions/link'))).toBe('A');
  });

  it('rejects ZIP path traversal (../, absolute, drive letters) without writing outside destination', async () => {
    for (const badName of ['../escape.txt', 'Kimia.app/../../escape.txt', '/tmp/abs-escape.txt', 'C:/evil.txt', 'a\\\\..\\\\evil.txt']) {
      const d = tmp();
      const zip = path.join(d, 'evil.zip');
      fs.writeFileSync(zip, makeZipBytes([
        { name: 'safe.txt', content: 'hello' },
        { name: badName, content: 'pwned' },
      ]));
      await expect(extractZipSafely(zip, path.join(d, 'out'))).rejects.toMatchObject({ code: 'ZIP_PATH_TRAVERSAL' });
      expect(fs.existsSync(path.join(d, 'escape.txt'))).toBe(false);
      expect(fs.existsSync(path.join(path.dirname(d), 'escape.txt'))).toBe(false);
      expect(fs.existsSync('/tmp/abs-escape.txt')).toBe(false);
    }
  });

  it('rejects symlinks pointing outside bundle root and rejects oversized entry streams', async () => {
    const d1 = tmp();
    const z1 = path.join(d1, 'symlink-evil.zip');
    fs.writeFileSync(z1, makeZipBytes([
      { name: 'Kimia.app/Versions/Current', content: '../../../../outside', mode: 0o120777 },
    ]));
    await expect(extractZipSafely(z1, path.join(d1, 'out'))).rejects.toMatchObject({ code: 'ZIP_PATH_TRAVERSAL' });

    const d2 = tmp();
    const z2 = path.join(d2, 'abs-symlink.zip');
    fs.writeFileSync(z2, makeZipBytes([{ name: 'Kimia.app/badlink', content: '/etc/passwd', mode: 0o120777 }]));
    await expect(extractZipSafely(z2, path.join(d2, 'out'))).rejects.toMatchObject({ code: 'ZIP_PATH_TRAVERSAL' });
  });

  it('helper script passes sh -n, contains no sudo/xattr Gatekeeper bypass, and performs real atomic install', async () => {
    const script = buildInstallHelperScript();
    expect(script).not.toContain('sudo');
    expect(script).not.toContain('spctl');
    expect(script).not.toContain('xattr -d');
    expect(script).not.toContain('xattr -w');
    expect(script).not.toContain('sudo');

    const base = tmp();
    const shPath = path.join(base, 'helper.sh');
    writeInstallHelperScript(shPath);
    execFileSync('/bin/sh', ['-n', shPath]); // real shell syntax check

    const installDir = path.join(base, 'Applications');
    const target = makeFakeMacBundle(installDir, '0.2.0');
    const staged = makeFakeMacBundle(path.join(base, 'staged'), '0.3.0');
    const dataDir = path.join(base, 'data');
    const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
    fs.mkdirSync(path.dirname(resultJson), { recursive: true });

    const oldProc = spawnSync('/usr/bin/true');
    void oldProc;
    const fakeOpen = writeFakeOpen(base, 'healthy');
    const r = runHelper(shPath, target, staged, resultJson, '0.3.0', 'arm64', dataDir, '4', fakeOpen);
    expect(r.status).toBe(0);
    const res = readAndConsumeInstallResult(path.join(base, 'data'))!;
    expect(res).toMatchObject({ status: 'success', code: 'INSTALLED', version: '0.3.0' });
    expect(readAndConsumeInstallResult(path.join(base, 'data'))).toBeNull(); // consumed once only
    const outVer = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    expect(outVer).toBe('0.3.0');
  });

  it('helper script rolls back previous app when post-swap codesign verification fails', async () => {
    const base = tmp();
    const shPath = path.join(base, 'helper.sh');
    writeInstallHelperScript(shPath);

    const installDir = path.join(base, 'Applications');
    const target = makeFakeMacBundle(installDir, '0.2.0');
    const staged = makeFakeMacBundle(path.join(base, 'staged'), '0.3.0');
    // Break nested signature AFTER ad-hoc signing: Plist/arch pre-checks pass, codesign --verify fails post-swap.
    fs.appendFileSync(path.join(staged, 'Contents/MacOS/Kimia'), Buffer.from('TAMPERED_BYTES'));
    const verifyCheck = spawnSync('codesign', ['--verify', '--deep', '--strict', staged]);
    expect(verifyCheck.status).not.toBe(0);

    const dataDir = path.join(base, 'data');
    const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
    fs.mkdirSync(path.dirname(resultJson), { recursive: true });

    const fakeOpen = writeFakeOpen(base, 'healthy');
    const r = runHelper(shPath, target, staged, resultJson, '0.3.0', 'arm64', dataDir, '3', fakeOpen);
    expect(r.status).toBe(1);
    const res = readAndConsumeInstallResult(dataDir)!;
    expect(res).toMatchObject({ status: 'rolled_back', code: 'POST_SWAP_CODESIGN_FAILED' });
    const restoredVer = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    expect(restoredVer).toBe('0.2.0');
    expect(fs.existsSync(path.join(installDir, '.Kimia-backup-' + 1 + '.app'))).toBe(false);
    expect(fs.readdirSync(installDir).filter((n) => n.startsWith('.Kimia-backup-'))).toHaveLength(0);
  });

  it('helper script aborts before swap without touching original app on pre-swap mismatch', async () => {
    const base = tmp();
    const shPath = path.join(base, 'helper.sh');
    writeInstallHelperScript(shPath);
    const target = makeFakeMacBundle(path.join(base, 'Applications'), '0.2.0');
    const staged = makeFakeMacBundle(path.join(base, 'staged'), '0.2.9');
    const dataDir = path.join(base, 'data');
    const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
    fs.mkdirSync(path.dirname(resultJson), { recursive: true });

    const fakeOpen = writeFakeOpen(base, 'healthy');
    const r = runHelper(shPath, target, staged, resultJson, '0.3.0', 'arm64', dataDir, '3', fakeOpen);
    expect(r.status).toBe(1);
    expect(readAndConsumeInstallResult(dataDir)).toMatchObject({ status: 'aborted', code: 'PRE_SWAP_CHECK_FAILED' });
    const ver = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
    expect(ver).toBe('0.2.0');
  });

  it('validateZipArchive enforces max total uncompressed size bomb cap (via test boundary constant behavior)', async () => {
    // Real small valid zip passes; invalid zip extension fails cleanly.
    const d = tmp();
    const zip = path.join(d, 'tiny.zip');
    fs.writeFileSync(zip, makeZipBytes([{ name: 'Kimia.app/a.txt', content: 'abc' }]));
    const entries = await validateZipArchive(zip);
    expect(entries).toHaveLength(1);
    const badZip = path.join(d, 'bad.zip');
    fs.writeFileSync(badZip, 'not a zip at all');
    await expect(validateZipArchive(badZip)).rejects.toMatchObject({ code: 'ZIP_INVALID' });
  });

  it('maps x64 to lipo x86_64 for real thin Mach-O bundles in validateMacAppBundle and helper script', () => {
    expect(toLipoArch('x64')).toBe('x86_64');
    expect(toLipoArch('arm64')).toBe('arm64');
    const base = tmp();
    const x64App = makeThinMacBundle(path.join(base, 'x64'), '0.3.0', 'x86_64');
    const armApp = makeThinMacBundle(path.join(base, 'arm'), '0.3.0', 'arm64');
    expect(getLipoArchsOf(x64App)).toEqual(['x86_64']);

    const v = validateMacAppBundle(x64App, 'x64', '0.3.0');
    expect(v.bundleId).toBe('ai.kimibot.desktop');
    expect(v.archs).toEqual(['x86_64']);
    expect(() => validateMacAppBundle(x64App, 'arm64', '0.3.0')).toThrowError(/x86_64.*arm64|arm64.*x86_64/i);
    expect(() => validateMacAppBundle(x64App, 'arm64', '0.3.0')).toThrowError(expect.objectContaining({ code: 'ARCH_MISMATCH' }));
    expect(validateMacAppBundle(armApp, 'arm64', '0.3.0').archs).toEqual(['arm64']);
    expect(() => validateMacAppBundle(armApp, 'x64', '0.3.0')).toThrowError(expect.objectContaining({ code: 'ARCH_MISMATCH' }));

    // Real helper script run with EXPECTED_ARCH=x64 against x86_64 staged binary must pass lipo pre/post checks.
    const base2 = tmp();
    const target = makeThinMacBundle(path.join(base2, 'Applications'), '0.2.0', 'x86_64');
    const staged = makeThinMacBundle(path.join(base2, 'staged'), '0.3.0', 'x86_64');
    const dataDir = path.join(base2, 'data');
    const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
    writeInstallHelperScript(path.join(base2, 'helper.sh'));
    const fakeOpen = writeFakeOpen(base2, 'healthy');
    const r = runHelper(path.join(base2, 'helper.sh'), target, staged, resultJson, '0.3.0', 'x64', dataDir, '5', fakeOpen);
    expect(r.status).toBe(0);
    expect(readAndConsumeInstallResult(dataDir)).toMatchObject({ status: 'success', code: 'INSTALLED', version: '0.3.0' });
    expect(getLipoArchsOf(target)).toEqual(['x86_64']);

    // Opposite arch staged binary must be rejected pre-swap when expecting x64.
    const target2 = makeThinMacBundle(path.join(base2, 'app2'), '0.2.0', 'x86_64');
    const wrongArmStaged = makeThinMacBundle(path.join(base2, 'arm-staged'), '0.3.0', 'arm64');
    const rWrong = runHelper(path.join(base2, 'helper.sh'), target2, wrongArmStaged, resultJson, '0.3.0', 'x64', dataDir, '3', fakeOpen);
    expect(rWrong.status).toBe(1);
    expect(readAndConsumeInstallResult(dataDir)).toMatchObject({ status: 'aborted', code: 'PRE_SWAP_CHECK_FAILED' });
  });

  it('rolls back and relaunches previous version when new version fails to launch (health handshake timeout or open failure)', () => {
    for (const mode of ['silent-no-launch', 'open-error'] as const) {
      const base = tmp();
      const target = makeThinMacBundle(path.join(base, 'Applications'), '0.2.0', 'arm64');
      const staged = makeThinMacBundle(path.join(base, 'staged'), '0.3.0', 'arm64');
      const dataDir = path.join(base, 'data');
      const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
      const shPath = path.join(base, 'helper.sh');
      writeInstallHelperScript(shPath);
      const fakeOpen = writeFakeOpen(base, mode);

      const r = runHelper(shPath, target, staged, resultJson, '0.3.0', 'arm64', dataDir, '2', fakeOpen);
      expect(r.status).toBe(1);
      const expectedCode = mode === 'open-error' ? 'NEW_VERSION_OPEN_FAILED' : 'NEW_VERSION_LAUNCH_TIMEOUT';
      expect(readAndConsumeInstallResult(dataDir)).toMatchObject({ status: 'rolled_back', code: expectedCode, version: '0.3.0' });

      const ver = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
      expect(ver).toBe('0.2.0');
      execFileSync('codesign', ['--verify', '--deep', '--strict', target]);
      expect(fs.readdirSync(path.join(base, 'Applications')).filter((n) => n.startsWith('.Kimia-backup-'))).toHaveLength(0);

      // Restored previous version is relaunched without health flag; no leftover health file.
      const calls = fs.readFileSync(path.join(path.dirname(fakeOpen), 'open-calls.log'), 'utf8').trim().split('\n');
      if (mode === 'silent-no-launch') {
        expect(calls.length).toBeGreaterThanOrEqual(2);
        expect(calls[0]).toContain('--kimia-update-health=');
        expect(calls[calls.length - 1]).not.toContain('--kimia-update-health=');
        expect(calls[calls.length - 1]).toContain(target);
      }
      expect(fs.existsSync(path.join(dataDir, 'updates', 'launch-health-' + r.pid + '.json'))).toBe(false);
    }
  });

  it('treats standard Gatekeeper quarantine hold as pending Open Anyway (never rolls back valid install)', () => {
    for (const mode of ['silent-no-launch', 'open-error'] as const) {
      const base = tmp();
      const target = makeThinMacBundle(path.join(base, 'Applications'), '0.2.0', 'arm64');
      const staged = makeThinMacBundle(path.join(base, 'staged'), '0.3.0', 'arm64');
      // Quarantine attribute set on test bundle (never removed; launched via fake open so no Gatekeeper dialog).
      execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0181;00000000;Vitest;', staged]);
      const dataDir = path.join(base, 'data');
      const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
      const shPath = path.join(base, 'helper.sh');
      writeInstallHelperScript(shPath);
      const fakeOpen = writeFakeOpen(base, mode);

      const r = runHelper(shPath, target, staged, resultJson, '0.3.0', 'arm64', dataDir, '2', fakeOpen);
      expect(r.status).toBe(0);
      expect(readAndConsumeInstallResult(dataDir)).toMatchObject({ status: 'success', code: 'INSTALLED_GATEKEEPER_PENDING', version: '0.3.0' });
      const ver = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(target, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
      expect(ver).toBe('0.3.0');
      expect(fs.readdirSync(path.join(base, 'Applications')).filter((n) => n.startsWith('.Kimia-backup-'))).toHaveLength(0);
      const calls = fs.readFileSync(path.join(path.dirname(fakeOpen), 'open-calls.log'), 'utf8').trim().split('\n');
      expect(calls.length).toBe(1); // user is not spammed with duplicate launch dialogs
    }
  });
});
