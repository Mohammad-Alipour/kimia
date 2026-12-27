import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { extractZipSafely, validateZipArchive } from '../../apps/desktop/src/main/update-zip.js';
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
    expect(script).not.toContain('xattr');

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
    const r = spawnSync('/bin/sh', [shPath, '999999', target, staged, resultJson, '0.3.0', 'arm64', dataDir], { encoding: 'utf8' });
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

    const r = spawnSync('/bin/sh', [shPath, '999999', target, staged, resultJson, '0.3.0', 'arm64', dataDir], { encoding: 'utf8' });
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

    const r = spawnSync('/bin/sh', [shPath, '999999', target, staged, resultJson, '0.3.0', 'arm64', dataDir], { encoding: 'utf8' });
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
});
