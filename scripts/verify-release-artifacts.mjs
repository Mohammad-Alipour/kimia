import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifySignedRelease } from './release-signing.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const getFlag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

const releaseDir = path.resolve(getFlag('--dir', path.join(root, 'release')));
const arches = getFlag('--arches', 'arm64,x64').split(',').map((s) => s.trim()).filter(Boolean);
const pkgVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const version = getFlag('--version', pkgVersion).replace(/^v/, '');
const pubPath = path.join(root, 'resources/keys/release-ed25519-public.pem');
const publicKeyPem = fs.readFileSync(pubPath, 'utf8');

const manifest = verifySignedRelease({ releaseDir, publicKeyPem, expectedVersion: version, expectedArches: arches });
console.log(`Release preflight PASS: ${manifest.assets.length} signed assets for Kimia ${version} (${arches.join(', ')}) — SHA256SUMS, sizes and Ed25519 signature all verified.`);
