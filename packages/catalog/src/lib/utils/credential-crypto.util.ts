import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface EncryptedPayload {
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
}

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;
const HEX_64 = /^[0-9a-f]{64}$/i;

export function parseCredentialEncryptionKey(hexKey: string): Buffer {
  if (!HEX_64.test(hexKey)) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).',
    );
  }
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== KEY_LENGTH_BYTES) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY must decode to exactly 32 bytes.',
    );
  }
  return key;
}

export function isEncryptedPayload(value: unknown): value is EncryptedPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record['iv'] === 'string' &&
    typeof record['tag'] === 'string' &&
    typeof record['ciphertext'] === 'string'
  );
}

export function encryptCredentials(
  data: Readonly<Record<string, string>>,
  key: Buffer,
): EncryptedPayload {
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const jsonString = JSON.stringify(data);
  const ciphertext = Buffer.concat([
    cipher.update(jsonString, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

export function decryptCredentials(
  payload: EncryptedPayload,
  key: Buffer,
): Record<string, unknown> {
  const iv = Buffer.from(payload.iv, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  const ciphertext = Buffer.from(payload.ciphertext, 'base64');
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  const parsed: unknown = JSON.parse(decrypted.toString('utf8'));
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Decrypted credentials payload is not an object.');
  }
  return parsed as Record<string, unknown>;
}

export function generateMaskedPreview(
  carrierCode: string,
  token: string,
): string {
  const cleanToken = token.trim();
  const last4 = cleanToken.length >= 4 ? cleanToken.slice(-4) : cleanToken;
  return `${carrierCode.toLowerCase()}_****${last4}`;
}
