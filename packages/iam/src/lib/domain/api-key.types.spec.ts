import { resolveApiKeyStatus } from './api-key.types';

const now = new Date('2026-09-24T03:00:00.000Z');

describe('resolveApiKeyStatus', () => {
  it('returns REVOKED for a revoked key even before it expires', () => {
    expect(
      resolveApiKeyStatus(
        { status: 'REVOKED', expiresAt: new Date('2099-01-01') },
        now,
      ),
    ).toBe('REVOKED');
  });

  it('returns EXPIRED at the exact expiry instant', () => {
    expect(resolveApiKeyStatus({ status: 'ACTIVE', expiresAt: now }, now)).toBe(
      'EXPIRED',
    );
  });

  it('returns ACTIVE one millisecond before expiry', () => {
    expect(
      resolveApiKeyStatus(
        { status: 'ACTIVE', expiresAt: new Date(now.getTime() + 1) },
        now,
      ),
    ).toBe('ACTIVE');
  });

  it('returns ACTIVE for a key without expiry', () => {
    expect(
      resolveApiKeyStatus({ status: 'ACTIVE', expiresAt: null }, now),
    ).toBe('ACTIVE');
  });
});
