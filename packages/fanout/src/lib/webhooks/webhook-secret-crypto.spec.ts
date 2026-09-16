import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecretPayload,
} from './webhook-secret-crypto';

describe('webhook secret AES-256-GCM', () => {
  const plaintext = 'whsec_abcdefghijklmnopqrstuvwxyz0123456789';

  beforeAll(() => {
    process.env.CREDENTIAL_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  it('round-trips a secret and stores a non-plaintext payload', () => {
    const stored = encryptSecret(plaintext);
    expect(stored).not.toContain(plaintext);
    expect(isEncryptedSecretPayload(stored)).toBe(true);
    expect(decryptSecret(stored)).toBe(plaintext);
  });

  it('uses a unique IV so two encryptions of the same secret differ', () => {
    expect(encryptSecret(plaintext)).not.toBe(encryptSecret(plaintext));
  });

  it('passes through legacy plaintext secrets for read compatibility', () => {
    expect(decryptSecret(plaintext)).toBe(plaintext);
  });

  it('rejects ciphertext when the encryption key is wrong', () => {
    const stored = encryptSecret(plaintext);
    const original = process.env.CREDENTIAL_ENCRYPTION_KEY;
    process.env.CREDENTIAL_ENCRYPTION_KEY =
      'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
    expect(() => decryptSecret(stored)).toThrow();
    process.env.CREDENTIAL_ENCRYPTION_KEY = original;
  });

  it('throws when CREDENTIAL_ENCRYPTION_KEY is missing', () => {
    const original = process.env.CREDENTIAL_ENCRYPTION_KEY;
    delete process.env.CREDENTIAL_ENCRYPTION_KEY;
    expect(() => encryptSecret(plaintext)).toThrow(
      'CREDENTIAL_ENCRYPTION_KEY environment variable is required and cannot be empty.',
    );
    process.env.CREDENTIAL_ENCRYPTION_KEY = original;
  });
});
