import { app, safeStorage } from 'electron';
import { AppError } from '@kimi-bot/protocol';
import type { SecretCipher } from '@kimi-bot/core';

const PREFIX = 'kb-safe:v1:';

/**
 * macOS safeStorage keys are stored in login Keychain under "<appName> Safe Storage".
 * Kimia keeps the historical "Kimi Bot Safe Storage" keychain service and the "kb-safe:v1:"
 * envelope prefix so ciphertexts written by earlier builds decrypt byte-for-byte after rebrand.
 * Electron caches the derived OSCrypt key for the process lifetime after first use, so a
 * single warm-up under the legacy name pins this key for both legacy and new ciphertexts.
 */
export function prepareSecretStorageKey(): void {
  app.setName('Kimi Bot');
  try {
    if (safeStorage.isEncryptionAvailable()) {
      safeStorage.encryptString('kimi-bot-keychain-pin');
    }
  } catch {
    // If Keychain is locked/unavailable at startup, cipher operations report a truthful error later.
  }
  app.setName('Kimia');
}

export function createElectronSecretCipher(): SecretCipher {
  return {
    kind: 'electron-safeStorage-keychain',
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt(plain: string): string {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new AppError('SECRET_STORE_UNAVAILABLE', 'macOS Keychain encryption via Electron safeStorage is unavailable; refusing to store secret unencrypted');
      }
      return PREFIX + safeStorage.encryptString(plain).toString('base64');
    },
    decrypt(ciphertext: string): string {
      if (!ciphertext.startsWith(PREFIX)) throw new AppError('MCP_SECRET_INVALID', 'Unrecognized encrypted secret envelope');
      if (!safeStorage.isEncryptionAvailable()) throw new AppError('SECRET_STORE_UNAVAILABLE', 'macOS Keychain encryption is unavailable');
      return safeStorage.decryptString(Buffer.from(ciphertext.slice(PREFIX.length), 'base64'));
    },
  };
}
