import { safeStorage } from 'electron';
import { AppError } from '@kimi-bot/protocol';
import type { SecretCipher } from '@kimi-bot/core';

const PREFIX = 'kb-safe:v1:';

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
