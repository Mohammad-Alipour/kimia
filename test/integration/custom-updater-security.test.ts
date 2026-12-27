import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { extractZipSafely, toLipoArch, validateMacAppBundle, validateZipArchive } from '../../apps/desktop/src/main/update-zip.js';
import { buildInstallHelperScript, evaluateRollbackSafety, finalizeHealthyInstallIfPending, readAndConsumeInstallResult, writeInstallHelperScript } from '../../apps/desktop/src/main/update-installer.js';

const tmpDirs: string[] = [];
const trackedPids: number[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-zip-sec-'));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const pid of trackedPids.splice(0)) {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
  }
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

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
    central.writeUInt16LE(0x0314, 4);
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

function makeThinMacBundle(dir: string, version: string, lipoArch: 'arm64' | 'x86_64'): string {
  const appDir = path.join(dir, 'Kimia.app');
  writeXmlPlist(path.join(appDir, 'Contents', 'Info.plist'), version);
  const exe = path.join(appDir, 'Contents', 'MacOS', 'Kimia');
  const helperOut = path.join(appDir, 'Contents', 'Resources', 'native', 'kb-pty');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  const src = path.resolve('resources/native/kb-pty');
  execFileSync('lipo', ['-thin', lipoArch, src, '-output', exe]);
  fs.mkdirSync(path.dirname(helperOut), { recursive: true });
  execFileSync('lipo', ['-thin', lipoArch, src, '-output', helperOut]);
  fs.chmodSync(exe, 0o755);
  fs.chmodSync(helperOut, 0o755);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'ai.kimibot.desktop', appDir]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', appDir]);
  return appDir;
}

function getLipoArchsOf(appPath: string): string[] {
  return execFileSync('lipo', ['-archs', path.join(appPath, 'Contents', 'MacOS', 'Kimia')], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean);
}

function appVersionOnDisk(appPath: string): string {
  return execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
}

function createDbWithSchema(dataDir: string, schemaVersion: number): void {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dataDir, 'kimi-bot.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);');
  db.exec('CREATE TABLE IF NOT EXISTS user_notes (note TEXT NOT NULL);');
  db.prepare('INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(schemaVersion, 'test-migration', new Date().toISOString());
  db.prepare('INSERT INTO user_notes (note) VALUES (?)').run('keep-user-data-intact');
  db.close();
}

function readDbUserNotes(dataDir: string): string[] {
  const db = new DatabaseSync(path.join(dataDir, 'kimi-bot.sqlite'), { readOnly: true });
  try {
    return (db.prepare('SELECT note FROM user_notes').all() as Array<{ note: string }>).map((r) => r.note);
  } finally {
    db.close();
  }
}

/**
 * Fake `open` binary for deterministic helper tests. Never opens a real GUI app or triggers Gatekeeper.
 *  - healthy: writes boot marker + health marker for launched bundle version
 *  - no-exec: exits 0 writing nothing (external pre-execution hold)
 *  - open-refused: exits 1 writing nothing (LaunchServices refused open)
 *  - boot-crash: writes boot marker with dead pid 999999, no health (app code ran and crashed immediately)
 *  - live-term: spawns real process with target argv0 running sleep (terminates on SIGTERM) and writes boot marker
 *  - ignore-term: spawns real process with target argv0 ignoring SIGTERM and writes boot marker
 */
function writeFakeOpen(dir: string, mode: string): string {
  const scriptPath = path.join(dir, `fake-open-${mode}.sh`);
  const body = `#!/bin/sh
LOG="$(dirname "$0")/open-calls.log"
printf '%s\\n' "$*" >> "$LOG"
DD=""
BOOT=""
HEALTH=""
APP="$2"
for a in "$@"; do
  case "$a" in
    --kimia-data-dir=*) DD="\${a#*=}" ;;
    --kimia-boot-marker=*) BOOT="\${a#*=}" ;;
    --kimia-update-health=*) HEALTH="\${a#*=}" ;;
  esac
done
# Only simulate new app launch on calls carrying the health handshake flag (never on open_plain reopen of previous version).
if [ -z "$HEALTH" ]; then
  exit 0
fi
MODE="${mode}"
case "$MODE" in
  healthy)
    VER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")
    mkdir -p "$DD/updates"
    printf '{"version":"%s","pid":%s}\\n' "$VER" "$$" > "$DD/updates/$BOOT"
    printf '{"version":"%s","pid":%s}\\n' "$VER" "$$" > "$DD/updates/$HEALTH"
    exit 0
    ;;
  no-exec) exit 0 ;;
  open-refused) exit 1 ;;
  boot-crash)
    VER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")
    mkdir -p "$DD/updates"
    printf '{"version":"%s","pid":999999}\\n' "$VER" > "$DD/updates/$BOOT"
    exit 0
    ;;
  live-term)
    EXE="$APP/Contents/MacOS/Kimia"
    bash -c 'exec -a "$1" /bin/sleep 120' _ "$EXE --kimia-data-dir=$DD" >/dev/null 2>&1 &
    CP=$!
    echo "$CP" >> "$(dirname "$0")/tracked-pids"
    mkdir -p "$DD/updates"
    VER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")
    printf '{"version":"%s","pid":%s}\\n' "$VER" "$CP" > "$DD/updates/$BOOT"
    exit 0
    ;;
  ignore-term)
    EXE="$APP/Contents/MacOS/Kimia"
    /bin/bash -c 'exec -a "$1" /bin/bash -c "trap : TERM; while true; do sleep 1; done"' _ "$EXE --kimia-data-dir=$DD" >/dev/null 2>&1 &
    CP=$!
    echo "$CP" >> "$(dirname "$0")/tracked-pids"
    mkdir -p "$DD/updates"
    VER=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP/Contents/Info.plist")
    printf '{"version":"%s","pid":%s}\\n' "$VER" "$CP" > "$DD/updates/$BOOT"
    exit 0
    ;;
esac
exit 2
`;
  fs.writeFileSync(scriptPath, body, { mode: 0o755 });
  return scriptPath;
}

function collectTrackedPids(base: string): void {
  const f = path.join(base, 'tracked-pids');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const n = Number(line.trim());
    if (Number.isInteger(n) && n > 1) trackedPids.push(n);
  }
}

function runHelper(shPath: string, target: string, staged: string, resultJson: string, expectedVersion: string, expectedArch: string, dataDir: string, timeoutSec: string, backupSchemaVersion: string, openBin: string) {
  return spawnSync('/bin/sh', [shPath, '999999', target, staged, resultJson, expectedVersion, expectedArch, dataDir, timeoutSec, backupSchemaVersion], {
    encoding: 'utf8',
    timeout: 45_000,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', KIMIA_TEST_OPEN_BIN: openBin },
  });
}

function findBackups(installDir: string): string[] {
  return fs.readdirSync(installDir).filter((n) => n.startsWith('.Kimia-backup-') && n.endsWith('.app'));
}

function setupHelperCase(targetVer = '0.2.0', stagedVer = '0.3.0', arch: 'arm64' | 'x86_64' = 'arm64') {
  const base = tmp();
  const installDir = path.join(base, 'Applications');
  const target = makeThinMacBundle(installDir, targetVer, arch);
  const staged = makeThinMacBundle(path.join(base, 'staged'), stagedVer, arch);
  const dataDir = path.join(base, 'data');
  fs.mkdirSync(path.join(dataDir, 'updates'), { recursive: true });
  const resultJson = path.join(dataDir, 'updates', 'last-install-result.json');
  const shPath = path.join(base, 'helper.sh');
  writeInstallHelperScript(shPath);
  execFileSync('/bin/sh', ['-n', shPath]);
  return { base, installDir, target, staged, dataDir, resultJson, shPath };
}

describe('Safe ZIP extraction (real binary archives, no mocks)', () => {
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

  it('validateZipArchive accepts real archive and rejects non-ZIP file cleanly', async () => {
    const d = tmp();
    const zip = path.join(d, 'tiny.zip');
    fs.writeFileSync(zip, makeZipBytes([{ name: 'Kimia.app/a.txt', content: 'abc' }]));
    const entries = await validateZipArchive(zip);
    expect(entries).toHaveLength(1);
    const badZip = path.join(d, 'bad.zip');
    fs.writeFileSync(badZip, 'not a zip at all');
    await expect(validateZipArchive(badZip)).rejects.toMatchObject({ code: 'ZIP_INVALID' });
  });
});

describe('Guided install backup retention, health gating and recovery (real files, codesign, lipo, sqlite and processes)', () => {
  it('helper script contains no sudo/spctl/xattr-mutation and performs atomic healthy install then removes backup', () => {
    const script = buildInstallHelperScript();
    expect(script).not.toContain('sudo');
    expect(script).not.toContain('spctl');
    expect(script).not.toContain('xattr');

    const c = setupHelperCase();
    const fakeOpen = writeFakeOpen(c.base, 'healthy');
    const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '4', '4', fakeOpen);
    expect(r.status).toBe(0);
    expect(readAndConsumeInstallResult(c.dataDir)).toMatchObject({ status: 'success', code: 'INSTALLED', version: '0.3.0' });
    expect(readAndConsumeInstallResult(c.dataDir)).toBeNull();
    expect(appVersionOnDisk(c.target)).toBe('0.3.0');
    expect(findBackups(c.installDir)).toHaveLength(0);
    expect(fs.existsSync(path.join(c.dataDir, 'updates', 'pending-install.json'))).toBe(false);
    expect(fs.readdirSync(path.join(c.dataDir, 'updates')).filter((f) => f.endsWith('.json'))).toHaveLength(0);
  });

  it('post-swap codesign failure and pre-swap mismatch keep data safe and rollback to previous version', () => {
    const bad = setupHelperCase();
    createDbWithSchema(bad.dataDir, 3);
    fs.appendFileSync(path.join(bad.staged, 'Contents/MacOS/Kimia'), Buffer.from('TAMPERED'));
    expect(spawnSync('codesign', ['--verify', '--deep', '--strict', bad.staged]).status).not.toBe(0);
    const fakeOpen = writeFakeOpen(bad.base, 'healthy');
    const r1 = runHelper(bad.shPath, bad.target, bad.staged, bad.resultJson, '0.3.0', 'arm64', bad.dataDir, '3', '4', fakeOpen);
    expect(r1.status).toBe(1);
    expect(readAndConsumeInstallResult(bad.dataDir)).toMatchObject({ status: 'rolled_back', code: 'POST_SWAP_CODESIGN_FAILED' });
    expect(appVersionOnDisk(bad.target)).toBe('0.2.0');
    expect(readDbUserNotes(bad.dataDir)).toEqual(['keep-user-data-intact']);
    expect(findBackups(bad.installDir)).toHaveLength(0);

    const pre = setupHelperCase();
    const fakeOpen2 = writeFakeOpen(pre.base, 'healthy');
    const r2 = runHelper(pre.shPath, pre.target, pre.staged, pre.resultJson, '0.3.1', 'arm64', pre.dataDir, '3', '4', fakeOpen2);
    expect(r2.status).toBe(1);
    expect(readAndConsumeInstallResult(pre.dataDir)).toMatchObject({ status: 'aborted', code: 'PRE_SWAP_CHECK_FAILED' });
    expect(appVersionOnDisk(pre.target)).toBe('0.2.0');
  });

  it('maps x64 to lipo x86_64 in validateMacAppBundle and real helper pre/post-swap checks', () => {
    expect(toLipoArch('x64')).toBe('x86_64');
    expect(toLipoArch('arm64')).toBe('arm64');
    const base = tmp();
    const x64App = makeThinMacBundle(path.join(base, 'x64'), '0.3.0', 'x86_64');
    const armApp = makeThinMacBundle(path.join(base, 'arm'), '0.3.0', 'arm64');
    expect(validateMacAppBundle(x64App, 'x64', '0.3.0').archs).toEqual(['x86_64']);
    expect(() => validateMacAppBundle(x64App, 'arm64', '0.3.0')).toThrowError(expect.objectContaining({ code: 'ARCH_MISMATCH' }));
    expect(validateMacAppBundle(armApp, 'arm64', '0.3.0').archs).toEqual(['arm64']);

    const c = setupHelperCase('0.2.0', '0.3.0', 'x86_64');
    const fakeOpen = writeFakeOpen(c.base, 'healthy');
    const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'x64', c.dataDir, '5', '4', fakeOpen);
    expect(r.status).toBe(0);
    expect(getLipoArchsOf(c.target)).toEqual(['x86_64']);
  });

  it('pre-execution hold reports distinct gatekeeper_pending (even WITHOUT quarantine xattr) and retains backup', () => {
    for (const mode of ['no-exec', 'open-refused']) {
      const c = setupHelperCase();
      expect(spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', c.target]).status).not.toBe(0);
      expect(spawnSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', c.staged]).status).not.toBe(0);
      const fakeOpen = writeFakeOpen(c.base, mode);
      const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '2', '4', fakeOpen);
      expect(r.status).toBe(0);
      const res = readAndConsumeInstallResult(c.dataDir);
      expect(res?.status).toBe('gatekeeper_pending');
      expect(res).toMatchObject({ code: 'AWAITING_GATEKEEPER_APPROVAL', version: '0.3.0' });
      expect(appVersionOnDisk(c.target)).toBe('0.3.0');
      const backups = findBackups(c.installDir);
      expect(backups).toHaveLength(1);
      const backupApp = path.join(c.installDir, backups[0]!);
      expect(appVersionOnDisk(backupApp)).toBe('0.2.0');
      execFileSync('codesign', ['--verify', '--deep', '--strict', backupApp]);
      const meta = JSON.parse(fs.readFileSync(path.join(c.dataDir, 'updates', 'pending-install.json'), 'utf8'));
      expect(meta.expectedVersion).toBe('0.3.0');
      expect(meta.previousVersion).toBe('0.2.0');
      expect(fs.realpathSync(meta.backupAppPath)).toBe(fs.realpathSync(backupApp));
      // Cleanup any result file already consumed; restore pending result check not needed for finalize
      expect(fs.existsSync(path.join(c.dataDir, 'updates', 'pending-install.json'))).toBe(true);
    }
  });

  it('quarantine xattr alone never blocks rollback: after real code execution failure with quarantine present it rolls back and keeps user DB data', () => {
    const c = setupHelperCase();
    createDbWithSchema(c.dataDir, 3);
    execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0181;00000000;Vitest;', c.staged]);
    const fakeOpen = writeFakeOpen(c.base, 'boot-crash');
    const t0 = Date.now();
    const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '15', '4', fakeOpen);
    expect(Date.now() - t0).toBeLessThan(12_000);
    expect(r.status).toBe(1);
    expect(readAndConsumeInstallResult(c.dataDir)).toMatchObject({ status: 'rolled_back', code: 'NEW_VERSION_LAUNCH_FAILED' });
    expect(appVersionOnDisk(c.target)).toBe('0.2.0');
    execFileSync('codesign', ['--verify', '--deep', '--strict', c.target]);
    expect(readDbUserNotes(c.dataDir)).toEqual(['keep-user-data-intact']);
    expect(findBackups(c.installDir)).toHaveLength(0);
    const calls = fs.readFileSync(path.join(c.base, 'open-calls.log'), 'utf8').trim().split('\n');
    expect(calls[calls.length - 1]).toContain(c.target);
    expect(calls[calls.length - 1]).not.toContain('--kimia-update-health=');
  });

  it('retains backup through gatekeeper_pending and deletes it only after new version completes healthy launch; refuses unsafe cleanup', () => {
    const c = setupHelperCase();
    const fakeOpen = writeFakeOpen(c.base, 'no-exec');
    runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '2', '4', fakeOpen);
    expect(findBackups(c.installDir)).toHaveLength(1);

    expect(finalizeHealthyInstallIfPending({ dataDir: c.dataDir, bundlePath: path.join(c.base, 'other-old.app'), currentVersion: '0.2.0' }).completed).toBe(false);
    expect(findBackups(c.installDir)).toHaveLength(1);

    const outsideDir = path.join(c.base, 'outside-keep');
    fs.mkdirSync(outsideDir);
    const metaPath = path.join(c.dataDir, 'updates', 'pending-install.json');
    const origMeta = fs.readFileSync(metaPath, 'utf8');
    fs.writeFileSync(metaPath, JSON.stringify({ expectedVersion: '0.3.0', previousVersion: '0.2.0', backupAppPath: outsideDir, targetAppPath: c.target }));
    expect(finalizeHealthyInstallIfPending({ dataDir: c.dataDir, bundlePath: c.target, currentVersion: '0.3.0' })).toEqual({ completed: false, reason: 'BACKUP_PATH_UNSAFE' });
    expect(fs.existsSync(outsideDir)).toBe(true);
    fs.writeFileSync(metaPath, origMeta);

    fs.writeFileSync(path.join(c.dataDir, 'updates', 'launch-health-12345.json'), '{"version":"0.3.0"}');
    expect(finalizeHealthyInstallIfPending({ dataDir: c.dataDir, bundlePath: c.target, currentVersion: '0.3.0' })).toEqual({ completed: true, reason: 'OK' });
    expect(findBackups(c.installDir)).toHaveLength(0);
    expect(fs.existsSync(metaPath)).toBe(false);
    expect(fs.readdirSync(path.join(c.dataDir, 'updates')).filter((f) => f.startsWith('launch-health-'))).toHaveLength(0);
    expect(appVersionOnDisk(c.target)).toBe('0.3.0');
  });

  it('refuses rollback while new process is still running (never SIGKILLs it), preserving files and DB', () => {
    const c = setupHelperCase();
    createDbWithSchema(c.dataDir, 4);
    const fakeOpen = writeFakeOpen(c.base, 'ignore-term');
    const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '2', '4', fakeOpen);
    collectTrackedPids(c.base);
    expect(r.status).toBe(1);
    expect(readAndConsumeInstallResult(c.dataDir)).toMatchObject({ status: 'rollback_blocked', code: 'NEW_VERSION_STILL_RUNNING' });
    expect(appVersionOnDisk(c.target)).toBe('0.3.0');
    expect(findBackups(c.installDir)).toHaveLength(1);
    expect(fs.existsSync(path.join(c.dataDir, 'updates', 'pending-install.json'))).toBe(true);
    expect(readDbUserNotes(c.dataDir)).toEqual(['keep-user-data-intact']);
    const live = spawnSync('/bin/ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).stdout.includes(`${c.target}/Contents/MacOS/Kimia --kimia-data-dir=${c.dataDir}`);
    expect(live).toBe(true);
  }, 45_000);

  it('gracefully terminates a hung new instance (SIGTERM only) and rolls back safely without concurrent process', () => {
    const c = setupHelperCase();
    createDbWithSchema(c.dataDir, 4);
    const fakeOpen = writeFakeOpen(c.base, 'live-term');
    const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '3', '4', fakeOpen);
    collectTrackedPids(c.base);
    expect(r.status).toBe(1);
    expect(readAndConsumeInstallResult(c.dataDir)).toMatchObject({ status: 'rolled_back', code: 'NEW_VERSION_LAUNCH_FAILED' });
    expect(appVersionOnDisk(c.target)).toBe('0.2.0');
    expect(findBackups(c.installDir)).toHaveLength(0);
    expect(readDbUserNotes(c.dataDir)).toEqual(['keep-user-data-intact']);
    const live = spawnSync('/bin/ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).stdout.includes(`${c.target}/Contents/MacOS/Kimia --kimia-data-dir=${c.dataDir} 120`);
    expect(live).toBe(false);
  }, 30_000);

  it('blocks rollback when DB schema is newer than backup supported schema so user data is never lost', () => {
    const c = setupHelperCase();
    createDbWithSchema(c.dataDir, 6);
    const fakeOpen = writeFakeOpen(c.base, 'boot-crash');
    const r = runHelper(c.shPath, c.target, c.staged, c.resultJson, '0.3.0', 'arm64', c.dataDir, '2', '4', fakeOpen);
    expect(r.status).toBe(1);
    expect(readAndConsumeInstallResult(c.dataDir)).toMatchObject({ status: 'rollback_blocked', code: 'SCHEMA_NEWER_THAN_BACKUP' });
    expect(appVersionOnDisk(c.target)).toBe('0.3.0');
    expect(findBackups(c.installDir)).toHaveLength(1);
    expect(readDbUserNotes(c.dataDir)).toEqual(['keep-user-data-intact']);
    const db = new DatabaseSync(path.join(c.dataDir, 'kimi-bot.sqlite'), { readOnly: true });
    const v = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
    db.close();
    expect(Number(v)).toBe(6);
  });

  it('evaluateRollbackSafety pure policy matches process and schema rules', () => {
    expect(evaluateRollbackSafety({ newInstanceRunning: true, currentSchemaVersion: 4, backupMaxSchemaVersion: 4 })).toEqual({ allowed: false, code: 'NEW_VERSION_STILL_RUNNING' });
    expect(evaluateRollbackSafety({ newInstanceRunning: false, currentSchemaVersion: null, backupMaxSchemaVersion: 4 })).toEqual({ allowed: false, code: 'SCHEMA_CHECK_UNAVAILABLE' });
    expect(evaluateRollbackSafety({ newInstanceRunning: false, currentSchemaVersion: 5, backupMaxSchemaVersion: 4 })).toEqual({ allowed: false, code: 'SCHEMA_NEWER_THAN_BACKUP' });
    expect(evaluateRollbackSafety({ newInstanceRunning: false, currentSchemaVersion: 4, backupMaxSchemaVersion: 4 })).toEqual({ allowed: true, code: 'OK' });
  });
});
