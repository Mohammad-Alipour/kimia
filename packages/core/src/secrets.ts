export interface SecretCipher {
  readonly kind: string;
  isAvailable(): boolean;
  encrypt(plain: string): string;
  decrypt(ciphertext: string): string;
}
