import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const WEBHOOK_SECRET_HEADER = 'X-SmartChain-Signature';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_HEX_LENGTH = 64;
const PAYLOAD_VERSION = 1 as const;

export interface EncryptedSecretPayload {
  v: typeof PAYLOAD_VERSION;
  alg: typeof ALGORITHM;
  iv: string;
  tag: string;
  ciphertext: string;
}

export function getCredentialEncryptionKey(): Buffer {
  const hexKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!hexKey) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY environment variable is required and cannot be empty.',
    );
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hexKey) || hexKey.length !== KEY_HEX_LENGTH) {
    throw new Error(
      'CREDENTIAL_ENCRYPTION_KEY must be a 64-character hex string (32 bytes).',
    );
  }
  return Buffer.from(hexKey, 'hex');
}

export function encryptSecret(plaintext: string): string {
  const key = getCredentialEncryptionKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const payload: EncryptedSecretPayload = {
    v: PAYLOAD_VERSION,
    alg: ALGORITHM,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
  return JSON.stringify(payload);
}

export function isEncryptedSecretPayload(value: string): boolean {
  if (!value.startsWith('{')) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isEncryptedPayload(parsed);
  } catch {
    return false;
  }
}

export function decryptSecret(stored: string): string {
  if (!isEncryptedSecretPayload(stored)) {
    return stored;
  }

  const payload = JSON.parse(stored) as EncryptedSecretPayload;
  const key = getCredentialEncryptionKey();
  const iv = Buffer.from(payload.iv, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  const ciphertext = Buffer.from(payload.ciphertext, 'base64');
  const decipher = createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString('utf8');
}

function isEncryptedPayload(value: unknown): value is EncryptedSecretPayload {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.v === PAYLOAD_VERSION &&
    record.alg === ALGORITHM &&
    typeof record.iv === 'string' &&
    typeof record.tag === 'string' &&
    typeof record.ciphertext === 'string'
  );
}
