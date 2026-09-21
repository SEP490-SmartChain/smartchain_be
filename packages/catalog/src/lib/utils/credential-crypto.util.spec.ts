import {
  decryptCredentials,
  encryptCredentials,
  generateMaskedPreview,
  parseCredentialEncryptionKey,
} from './credential-crypto.util';

describe('CredentialCryptoUtil', () => {
  const TEST_KEY_HEX =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const key = parseCredentialEncryptionKey(TEST_KEY_HEX);

  it('validates 64-hex encryption key successfully', () => {
    expect(key).toBeInstanceOf(Buffer);
    expect(key.length).toBe(32);
  });

  it('rejects invalid key formats', () => {
    expect(() => parseCredentialEncryptionKey('too_short')).toThrow();
    expect(() => parseCredentialEncryptionKey('zz'.repeat(32))).toThrow();
  });

  it('encrypts and decrypts credentials payload roundtrip (AES-256-GCM)', () => {
    const payload = {
      apiToken: 'ghtk_secret_token_123456789',
      shopId: '998877',
    };

    const encrypted = encryptCredentials(payload, key);
    expect(encrypted.iv).toBeDefined();
    expect(encrypted.tag).toBeDefined();
    expect(encrypted.ciphertext).toBeDefined();

    const decrypted = decryptCredentials(encrypted, key);
    expect(decrypted).toEqual(payload);
  });

  it('produces different ciphertexts for identical plaintext due to random IV', () => {
    const payload = { apiToken: 'constant_token_value' };
    const enc1 = encryptCredentials(payload, key);
    const enc2 = encryptCredentials(payload, key);

    expect(enc1.iv).not.toEqual(enc2.iv);
    expect(enc1.ciphertext).not.toEqual(enc2.ciphertext);
  });

  it('fails decryption if auth tag is tampered with', () => {
    const encrypted = encryptCredentials({ token: 'test' }, key);
    const tampered = {
      ...encrypted,
      tag: Buffer.from('tampered_tag_16b').toString('base64'),
    };

    expect(() => decryptCredentials(tampered, key)).toThrow();
  });

  it('generates masked preview according to SRS line 549 (carrierCode_****last4)', () => {
    expect(generateMaskedPreview('GHTK', 'token-abcdef-3f9a')).toBe(
      'ghtk_****3f9a',
    );
    expect(generateMaskedPreview('GHN', '9988')).toBe('ghn_****9988');
    expect(generateMaskedPreview('Viettel_Post', '12')).toBe(
      'viettel_post_****12',
    );
  });
});
