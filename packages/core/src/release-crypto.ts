import crypto from 'node:crypto';
import fs from 'node:fs';
import { AppError, RELEASE_MANIFEST_FILE_NAME, ReleaseManifestSchema, TRUSTED_RELEASE_PUBLIC_KEY_PEM, type ReleaseManifest } from '@kimi-bot/protocol';

export function sha256HexOfBuffer(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function sha256HexOfFile(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let pos = 0;
    while (pos < size) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, size - pos), pos);
      if (n <= 0) break;
      hash.update(chunk.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function signReleaseManifestBytes(bytes: Uint8Array, privateKeyPem: string): string {
  const key = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, Buffer.from(bytes), key).toString('base64');
}

export function verifyReleaseManifestSignature(rawBytes: Uint8Array, signatureBase64: string, publicKeyPem: string = TRUSTED_RELEASE_PUBLIC_KEY_PEM): boolean {
  try {
    const clean = signatureBase64.trim();
    const sig = Buffer.from(clean, 'base64');
    if (sig.length !== 64) return false;
    const pub = crypto.createPublicKey(publicKeyPem);
    if (pub.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, Buffer.from(rawBytes), pub, sig);
  } catch {
    return false;
  }
}

/** Verifies Ed25519 signature on raw file bytes FIRST, then parses & validates Zod schema and structural uniqueness. */
export function verifyAndParseReleaseManifest(rawBytes: Uint8Array, signatureBase64: string, publicKeyPem: string = TRUSTED_RELEASE_PUBLIC_KEY_PEM): ReleaseManifest {
  if (!verifyReleaseManifestSignature(rawBytes, signatureBase64, publicKeyPem)) {
    throw new AppError('RELEASE_SIGNATURE_INVALID', 'Release manifest Ed25519 signature verification failed');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBytes).toString('utf8'));
  } catch {
    throw new AppError('RELEASE_MANIFEST_INVALID', 'Release manifest is not valid JSON');
  }
  const res = ReleaseManifestSchema.safeParse(parsed);
  if (!res.success) {
    throw new AppError('RELEASE_MANIFEST_INVALID', `Release manifest failed schema validation: ${res.error.issues[0]?.message ?? 'invalid'}`);
  }
  const seen = new Set<string>();
  for (const a of res.data.assets) {
    const key = `${a.platform}:${a.arch}:${a.format}`;
    if (seen.has(key)) throw new AppError('RELEASE_MANIFEST_INVALID', `Duplicate asset entry for ${key} in signed manifest`);
    seen.add(key);
  }
  return res.data;
}

export function buildSignedReleaseManifestFiles(manifest: ReleaseManifest, privateKeyPem: string): { jsonBytes: Buffer; signatureBase64: string } {
  const jsonBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const signatureBase64 = signReleaseManifestBytes(jsonBytes, privateKeyPem);
  const matchingPubPem = crypto.createPublicKey(crypto.createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString();
  verifyAndParseReleaseManifest(jsonBytes, signatureBase64, matchingPubPem);
  return { jsonBytes, signatureBase64 };
}

export const RELEASE_MANIFEST_NAME = RELEASE_MANIFEST_FILE_NAME;
