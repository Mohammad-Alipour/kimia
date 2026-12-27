import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MANIFEST_NAME = 'kimia-release.json';
const SIG_NAME = 'kimia-release.json.sig';
const SUMS_NAME = 'SHA256SUMS.txt';

export function sha256FileHex(filePath) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let pos = 0;
    while (pos < size) {
      const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

export function normalizePrivateKeyPem(raw) {
  if (!raw || !raw.trim()) throw new Error('KIMIA_RELEASE_SIGNING_KEY secret is empty');
  const trimmed = raw.trim();
  const pem = trimmed.includes('\\n') && !trimmed.includes('\n') ? trimmed.replace(/\\n/g, '\n') : trimmed;
  crypto.createPrivateKey(pem); // validates PEM
  return pem.endsWith('\n') ? pem : `${pem}\n`;
}

export function signReleaseManifest({ releaseDir, version, channel = 'stable', releaseNotes = '', privateKeyPem, arches = ['arm64', 'x64'] }) {
  if (!/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`Invalid version ${version}`);
  const cleanVer = version.replace(/^v/, '');
  const assets = [];
  const sumsLines = [];

  for (const arch of arches) {
    if (!['arm64', 'x64'].includes(arch)) throw new Error(`Unsupported arch ${arch}`);
    for (const format of ['zip', 'dmg']) {
      const fileName = `Kimia-${cleanVer}-${arch}.${format}`;
      const full = path.join(releaseDir, fileName);
      if (!fs.existsSync(full)) throw new Error(`Missing release artifact: ${fileName}`);
      const sizeBytes = fs.statSync(full).size;
      if (sizeBytes <= 0) throw new Error(`Empty artifact: ${fileName}`);
      const sha256 = sha256FileHex(full);
      assets.push({ platform: 'darwin', arch, format, fileName, sizeBytes, sha256 });
    }
  }

  assets.sort((a, b) => a.fileName.localeCompare(b.fileName));
  const manifest = {
    schemaVersion: 1,
    product: 'Kimia',
    appId: 'ai.kimibot.desktop',
    version: cleanVer,
    channel,
    platform: 'darwin',
    publishedAt: new Date().toISOString(),
    minCurrentVersion: '0.1.0',
    releaseNotes,
    assets,
  };

  const jsonText = `${JSON.stringify(manifest, null, 2)}\n`;
  const key = crypto.createPrivateKey(privateKeyPem);
  const sigB64 = crypto.sign(null, Buffer.from(jsonText, 'utf8'), key).toString('base64');
  if (!crypto.verify(null, Buffer.from(jsonText, 'utf8'), crypto.createPublicKey(key), Buffer.from(sigB64, 'base64'))) {
    throw new Error('Self-verification of generated manifest signature failed');
  }

  fs.writeFileSync(path.join(releaseDir, MANIFEST_NAME), jsonText, { mode: 0o644 });
  fs.writeFileSync(path.join(releaseDir, SIG_NAME), `${sigB64}\n`, { mode: 0o644 });

  const filesForSums = [
    ...assets.map((a) => a.fileName),
    MANIFEST_NAME,
    SIG_NAME,
  ].sort();
  for (const f of filesForSums) sumsLines.push(`${sha256FileHex(path.join(releaseDir, f))}  ${f}`);
  fs.writeFileSync(path.join(releaseDir, SUMS_NAME), sumsLines.join('\n') + '\n', { mode: 0o644 });
  return { manifest, sumsLines };
}

export function verifySignedRelease({ releaseDir, publicKeyPem, expectedVersion, expectedArches = ['arm64', 'x64'] }) {
  const manifestPath = path.join(releaseDir, MANIFEST_NAME);
  const sigPath = path.join(releaseDir, SIG_NAME);
  if (!fs.existsSync(manifestPath) || !fs.existsSync(sigPath)) throw new Error('Signed manifest or signature file missing');
  const manifestBytes = fs.readFileSync(manifestPath);
  const sigB64 = fs.readFileSync(sigPath, 'utf8').trim();
  const pub = crypto.createPublicKey(publicKeyPem);
  if (pub.asymmetricKeyType !== 'ed25519') throw new Error('Trusted key is not Ed25519');
  if (!crypto.verify(null, manifestBytes, pub, Buffer.from(sigB64, 'base64'))) throw new Error('Ed25519 signature verification failed on manifest');

  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest.appId !== 'ai.kimibot.desktop' || manifest.product !== 'Kimia') throw new Error('Manifest product/appId mismatch');
  if (expectedVersion && manifest.version !== expectedVersion.replace(/^v/, '')) throw new Error('Manifest version mismatch');
  for (const arch of expectedArches) {
    for (const format of ['zip', 'dmg']) {
      const entry = manifest.assets.find((a) => a.arch === arch && a.format === format);
      if (!entry) throw new Error(`Manifest missing asset for ${arch} ${format}`);
      const full = path.join(releaseDir, entry.fileName);
      if (!fs.existsSync(full)) throw new Error(`Artifact missing on disk: ${entry.fileName}`);
      if (fs.statSync(full).size !== entry.sizeBytes) throw new Error(`Size mismatch for ${entry.fileName}`);
      if (sha256FileHex(full) !== entry.sha256.toLowerCase()) throw new Error(`SHA-256 mismatch for ${entry.fileName}`);
    }
  }

  execSumsCheck(releaseDir);
  return manifest;
}

function execSumsCheck(releaseDir) {
  const sumsFile = path.join(releaseDir, SUMS_NAME);
  if (!fs.existsSync(sumsFile)) throw new Error('SHA256SUMS.txt missing');
  // Use built-in crypto verification of each line (cross-platform deterministic, no shell)
  const lines = fs.readFileSync(sumsFile, 'utf8').trim().split('\n').filter(Boolean);
  for (const line of lines) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?([A-Za-z0-9._-]+)$/);
    if (!m) throw new Error(`Invalid SHA256SUMS line format`);
    const [, expected, fileName] = m;
    if (fileName.includes('/') || fileName.includes('..')) throw new Error('Unsafe filename in SHA256SUMS');
    const actual = sha256FileHex(path.join(releaseDir, fileName));
    if (actual !== expected) throw new Error(`SHA256SUMS mismatch for ${fileName}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getFlag = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const releaseDir = path.resolve(getFlag('--dir', 'release'));
  const version = getFlag('--version', JSON.parse(fs.readFileSync('package.json', 'utf8')).version);
  const arches = getFlag('--arches', 'arm64,x64').split(',').map((s) => s.trim()).filter(Boolean);
  const cleanVersionForChannel = version.replace(/^v/, '');
  const defaultChannel = cleanVersionForChannel.includes('-') ? 'beta' : 'stable';
  const channel = getFlag('--channel', defaultChannel);
  if (!['stable', 'beta'].includes(channel)) throw new Error(`Invalid channel ${channel}`);
  let notes = getFlag('--notes', '');
  if (!notes) {
    try {
      const cl = fs.readFileSync('CHANGELOG.md', 'utf8');
      const m = cl.split('\n');
      const out = [];
      let inside = false;
      for (const line of m) {
        if (/^##\s+\[?/.test(line)) { if (inside) break; if (line.includes(`[${version.replace(/^v/, '')}]`)) inside = true; }
        if (inside) out.push(line);
      }
      notes = out.join('\n').replace(/^##[^\n]*\n/, '').trim() || 'Signed Kimia release (Ed25519 + SHA-256 verified).';
    } catch { notes = 'Signed Kimia release (Ed25519 + SHA-256 verified).'; }
  }
  const privateKeyPem = normalizePrivateKeyPem(process.env.KIMIA_RELEASE_SIGNING_KEY);
  const { manifest } = signReleaseManifest({ releaseDir, version, channel, releaseNotes: notes, privateKeyPem, arches });
  console.log(`Signed ${MANIFEST_NAME} + ${SIG_NAME} + ${SUMS_NAME} for version ${manifest.version} (${arches.join(', ')})`);
}
