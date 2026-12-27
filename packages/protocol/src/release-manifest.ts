import { z } from 'zod';

/**
 * Public key embedded in Kimia builds to verify Ed25519 signatures over `kimia-release.json`.
 * The matching private key lives ONLY in GitHub Actions secret KIMIA_RELEASE_SIGNING_KEY
 * (and offline backup on the owner's machine outside the repository).
 */
export const TRUSTED_RELEASE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAyHYOjuQLVUEHp+IgX6m29rjv+uA1ypq+DzrJr486XZY=
-----END PUBLIC KEY-----`;

export const RELEASE_MANIFEST_FILE_NAME = 'kimia-release.json';
export const RELEASE_SIGNATURE_FILE_NAME = 'kimia-release.json.sig';
export const RELEASE_SUMS_FILE_NAME = 'SHA256SUMS.txt';

export const ReleaseChannelSchema = z.enum(['stable', 'beta']);
export const CpuArchSchema = z.enum(['arm64', 'x64']);
export const AssetFormatSchema = z.enum(['zip', 'dmg']);

export const ReleaseAssetSchema = z.object({
  platform: z.literal('darwin'),
  arch: CpuArchSchema,
  format: AssetFormatSchema,
  fileName: z.string().min(8).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
  sizeBytes: z.number().int().positive().max(5 * 1024 * 1024 * 1024),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
});

export const ReleaseManifestSchema = z.object({
  schemaVersion: z.literal(1),
  product: z.literal('Kimia'),
  appId: z.literal('ai.kimibot.desktop'),
  version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/),
  channel: ReleaseChannelSchema,
  platform: z.literal('darwin'),
  publishedAt: z.string().min(4).max(80),
  minCurrentVersion: z.string().max(40).nullable().optional(),
  releaseNotes: z.string().max(60000).default(''),
  assets: z.array(ReleaseAssetSchema).min(1),
});

export type ReleaseChannel = z.infer<typeof ReleaseChannelSchema>;
export type CpuArch = z.infer<typeof CpuArchSchema>;
export type ReleaseAsset = z.infer<typeof ReleaseAssetSchema>;
export type ReleaseManifest = z.infer<typeof ReleaseManifestSchema>;
