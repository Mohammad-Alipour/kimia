import { AppError, MCP_SECRET_MASK, type McpTransport, type McpServerDef } from '@kimi-bot/protocol';
export { MCP_SECRET_MASK };
import { randomUUID } from 'node:crypto';
import type { RepositoryStore } from '@kimi-bot/storage';
import type { SecretCipher } from './secrets.js';

export const SECRET_REF_PREFIX = 'secret-ref:';

const SENSITIVE_KEY = /token|secret|password|passwd|api[-_]?key|apikey|authorization|auth|credential|cookie|private[-_]?key|bearer|session[-_]?key/i;

export function isSensitiveMcpKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

export function isMcpSecretRef(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(SECRET_REF_PREFIX);
}

export function secretRefOf(value: string): string {
  return value.slice(SECRET_REF_PREFIX.length);
}

export function extractSecretRefs(transport: McpTransport | null | undefined): string[] {
  if (!transport) return [];
  const refs: string[] = [];
  const values = transport.type === 'stdio' ? Object.values(transport.env) : Object.values(transport.headers);
  for (const v of values) if (isMcpSecretRef(v)) refs.push(secretRefOf(v));
  return refs;
}

export function publicMcpTransport<T extends McpTransport>(transport: T): T {
  if (transport.type === 'stdio') {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(transport.env)) env[k] = isMcpSecretRef(v) || isSensitiveMcpKey(k) ? MCP_SECRET_MASK : v;
    return { ...transport, env } as T;
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(transport.headers)) headers[k] = isMcpSecretRef(v) || isSensitiveMcpKey(k) ? MCP_SECRET_MASK : v;
  return { ...transport, headers } as T;
}

export function publicMcpServer(def: McpServerDef): McpServerDef {
  return { ...def, transport: publicMcpTransport(def.transport) };
}

function sealEntryMap(
  entries: Record<string, string>,
  previousEntries: Record<string, string>,
  store: RepositoryStore,
  cipher: SecretCipher | undefined,
): { sealed: Record<string, string>; usedRefs: Set<string> } {
  const sealed: Record<string, string> = {};
  const usedRefs = new Set<string>();
  for (const [k, rawV] of Object.entries(entries)) {
    const value = String(rawV);
    if (value === MCP_SECRET_MASK) {
      const prev = previousEntries[k];
      if (isMcpSecretRef(prev)) {
        sealed[k] = prev;
        usedRefs.add(secretRefOf(prev));
        continue;
      }
      // Legacy plaintext row kept via masked UI field: encrypt it now rather than throwing or persisting plaintext.
      if (prev && isSensitiveMcpKey(k) && prev !== MCP_SECRET_MASK) {
        if (!cipher || !cipher.isAvailable()) {
          throw new AppError('SECRET_STORE_UNAVAILABLE', `Secure secret storage is unavailable to seal legacy secret '${k}'`);
        }
        const ref = randomUUID();
        store.putSecretBlob(ref, cipher.encrypt(prev));
        usedRefs.add(ref);
        sealed[k] = `${SECRET_REF_PREFIX}${ref}`;
        continue;
      }
      throw new AppError('MCP_SECRET_MISSING', `No previously stored secret exists for '${k}'`);
    }
    // Preserve an existing secret reference verbatim; never double-encrypt or re-wrap a reference string.
    if (isMcpSecretRef(value)) {
      sealed[k] = value;
      usedRefs.add(secretRefOf(value));
      continue;
    }
    // Explicitly setting KEY= deletes/revokes the stored secret for that key (and blob cleanup below removes it).
    if (value === '') continue;
    if (!isSensitiveMcpKey(k)) {
      sealed[k] = value;
      continue;
    }
    if (!cipher || !cipher.isAvailable()) {
      throw new AppError('SECRET_STORE_UNAVAILABLE', `Secure secret storage is unavailable; cannot store sensitive MCP field '${k}' in plaintext`);
    }
    const prev = previousEntries[k];
    if (isMcpSecretRef(prev)) {
      const prevCipher = store.getSecretBlob(secretRefOf(prev));
      if (prevCipher && cipher.decrypt(prevCipher) === value) {
        sealed[k] = prev;
        usedRefs.add(secretRefOf(prev));
        continue;
      }
    }
    const ref = randomUUID();
    store.putSecretBlob(ref, cipher.encrypt(value));
    usedRefs.add(ref);
    sealed[k] = `${SECRET_REF_PREFIX}${ref}`;
  }
  return { sealed, usedRefs };
}

export function sealMcpTransportForStorage<T extends McpTransport>(input: {
  transport: T;
  previous: McpTransport | null;
  store: RepositoryStore;
  cipher: SecretCipher | undefined;
}): T {
  const { transport, previous, store, cipher } = input;
  // Transactional so rotated/replaced/deleted secret blobs and the server row commit or roll back together.
  return store.db.tx(() => {
    const prevRefs = extractSecretRefs(previous);
    if (transport.type === 'stdio') {
      const prevEnv = previous?.type === 'stdio' ? previous.env : {};
      const { sealed, usedRefs } = sealEntryMap(transport.env, prevEnv, store, cipher);
      store.deleteSecretBlobsForRefs(prevRefs.filter((r) => !usedRefs.has(r)));
      return { type: 'stdio', command: transport.command, args: [...transport.args], env: sealed } as T;
    }
    const prevHeaders = previous?.type === 'http' ? previous.headers : {};
    const { sealed, usedRefs } = sealEntryMap(transport.headers, prevHeaders, store, cipher);
    store.deleteSecretBlobsForRefs(prevRefs.filter((r) => !usedRefs.has(r)));
    return { type: 'http', url: transport.url, headers: sealed } as T;
  });
}

export function findPlaintextMcpSecrets(transport: McpTransport | null | undefined): Array<{ key: string; value: string }> {
  if (!transport) return [];
  const out: Array<{ key: string; value: string }> = [];
  const map = transport.type === 'stdio' ? transport.env : transport.headers;
  for (const [k, v] of Object.entries(map)) {
    if (isSensitiveMcpKey(k) && v && !isMcpSecretRef(v) && v !== MCP_SECRET_MASK) out.push({ key: k, value: v });
  }
  return out;
}

export function resolveMcpTransportSecrets(
  stored: McpTransport,
  store: RepositoryStore,
  cipher: SecretCipher | undefined,
): McpTransport {
  const resolveMap = (map: Record<string, string>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(map)) {
      if (!isMcpSecretRef(v)) {
        out[k] = v;
        continue;
      }
      if (!cipher || !cipher.isAvailable()) {
        throw new AppError('SECRET_STORE_UNAVAILABLE', 'Secure secret storage is unavailable to decrypt MCP credentials');
      }
      const ct = store.getSecretBlob(secretRefOf(v));
      if (!ct) throw new AppError('MCP_SECRET_MISSING', `Stored secret for '${k}' was not found; re-enter the secret value`);
      out[k] = cipher.decrypt(ct);
    }
    return out;
  };
  if (stored.type === 'stdio') return { ...stored, env: resolveMap(stored.env) };
  return { ...stored, headers: resolveMap(stored.headers) };
}

export function collectPlaintextSecrets(transport: McpTransport | null | undefined): string[] {
  if (!transport) return [];
  const vals = transport.type === 'stdio' ? Object.values(transport.env) : Object.values(transport.headers);
  return vals.filter((v) => v && v.length >= 3 && !isMcpSecretRef(v) && v !== MCP_SECRET_MASK);
}

export function redactSecretsInText(text: string, secrets: string[]): string {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (s && s.length >= 3) out = out.split(s).join('[REDACTED]');
  }
  return out.slice(0, 600);
}
