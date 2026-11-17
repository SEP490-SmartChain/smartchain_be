import { describe, expect, it } from '@jest/globals';

import { PasswordHasher } from './password-hasher';

describe('PasswordHasher', () => {
  const hasher = new PasswordHasher();

  it('hashes and verifies a real password', async () => {
    const stored = await hasher.hash('CorrectHorseBatteryStaple');
    await expect(
      hasher.verify(stored, 'CorrectHorseBatteryStaple'),
    ).resolves.toBe(true);
    await expect(hasher.verify(stored, 'wrong-password')).resolves.toBe(false);
  });

  it('fails closed without throwing for Google users without a password', async () => {
    await expect(hasher.verify('', 'anything')).resolves.toBe(false);
    await expect(hasher.verify(undefined, 'anything')).resolves.toBe(false);
    await expect(hasher.verify('not-a-hash', 'anything')).resolves.toBe(false);
  });
});
