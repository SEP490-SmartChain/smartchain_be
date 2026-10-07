import {
  apiKeyMatchesHash,
  hashApiKey,
  issueApiKey,
  readApiKeyPrefix,
} from './api-key-codec';

const WELL_FORMED_KEY = `sck_0123456789abcdef_${'A'.repeat(43)}`;

describe('api key codec', () => {
  describe('issueApiKey', () => {
    it('issues a key whose prefix and hash identify it without storing the secret', () => {
      const issued = issueApiKey();

      expect(issued.rawKey).toMatch(/^orca_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
      expect(readApiKeyPrefix(issued.rawKey)).toBe(issued.keyPrefix);
      expect(apiKeyMatchesHash(issued.rawKey, issued.keyHash)).toBe(true);
      expect(issued.keyHash).not.toContain(issued.rawKey.slice(21));
    });

    it('issues a different prefix and secret on every call', () => {
      const first = issueApiKey();
      const second = issueApiKey();

      expect(second.keyPrefix).not.toBe(first.keyPrefix);
      expect(second.rawKey).not.toBe(first.rawKey);
    });
  });

  describe('hashApiKey', () => {
    it('returns the SHA-256 hex digest of the full key', () => {
      expect(hashApiKey('abc')).toBe(
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
    });
  });

  describe('readApiKeyPrefix', () => {
    it('accepts ORCA keys while preserving existing legacy credentials', () => {
      expect(readApiKeyPrefix(WELL_FORMED_KEY.replace('sck_', 'orca_'))).toBe(
        '0123456789abcdef',
      );
    });
    it('returns the public prefix of a well-formed key', () => {
      expect(readApiKeyPrefix(WELL_FORMED_KEY)).toBe('0123456789abcdef');
    });

    it.each([
      ['an empty value', ''],
      ['a JWT bearer token', 'eyJhbGciOiJIUzI1NiJ9.e30.signature'],
      ['another product tag', `sk_0123456789abcdef_${'A'.repeat(43)}`],
      ['an upper-case prefix', `sck_0123456789ABCDEF_${'A'.repeat(43)}`],
      ['a short prefix', `sck_0123456789abcde_${'A'.repeat(43)}`],
      ['a short secret', `sck_0123456789abcdef_${'A'.repeat(42)}`],
      ['a long secret', `sck_0123456789abcdef_${'A'.repeat(44)}`],
      ['a secret outside base64url', `sck_0123456789abcdef_${'+'.repeat(43)}`],
      ['surrounding whitespace', ` ${WELL_FORMED_KEY} `],
    ])('returns null for %s', (_case, value) => {
      expect(readApiKeyPrefix(value)).toBeNull();
    });
  });

  describe('apiKeyMatchesHash', () => {
    it('rejects a different key that shares the same prefix', () => {
      const stored = hashApiKey(WELL_FORMED_KEY);
      const forged = `sck_0123456789abcdef_${'B'.repeat(43)}`;

      expect(apiKeyMatchesHash(forged, stored)).toBe(false);
    });

    it('rejects a stored hash of the wrong length without throwing', () => {
      expect(apiKeyMatchesHash(WELL_FORMED_KEY, 'abc')).toBe(false);
    });
  });
});
