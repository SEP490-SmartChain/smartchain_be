import { AuthClock } from '../adapters/auth-clock';
import { hashApiKey } from '../adapters/api-key-codec';
import type { StoredApiKey } from '../domain/api-key.types';
import { ApiKeyRepository } from '../repositories/api-key.repository';
import { ApiKeyAuthService } from './api-key-auth.service';

const RAW_KEY = `sck_0123456789abcdef_${'A'.repeat(43)}`;
const NOW = new Date('2026-09-24T03:00:00.000Z');

function storedKey(overrides: Partial<StoredApiKey> = {}): StoredApiKey {
  return {
    id: '00000000-0000-4000-8000-0000000000a1',
    tenantId: '00000000-0000-4000-8000-000000000002',
    keyHash: hashApiKey(RAW_KEY),
    scopes: ['catalog:write'],
    isTenantActive: true,
    ...overrides,
  };
}

function harness(stored: StoredApiKey | null = storedKey()) {
  const repository: jest.Mocked<ApiKeyRepository> = {
    findActiveByPrefix: jest.fn().mockResolvedValue(stored),
  };
  const clock = { now: () => NOW } as AuthClock;
  return { repository, service: new ApiKeyAuthService(repository, clock) };
}

describe('ApiKeyAuthService.authenticate', () => {
  it('returns the tenant identity bound to the key when the scope is granted', async () => {
    const h = harness();

    await expect(
      h.service.authenticate(RAW_KEY, ['catalog:write']),
    ).resolves.toEqual({
      apiKeyId: '00000000-0000-4000-8000-0000000000a1',
      tenantId: '00000000-0000-4000-8000-000000000002',
      scopes: ['catalog:write'],
    });
    expect(h.repository.findActiveByPrefix).toHaveBeenCalledWith(
      '0123456789abcdef',
      NOW,
    );
  });

  it('rejects with AUTH.UNAUTHENTICATED without a database lookup when the key is malformed', async () => {
    const h = harness();

    await expect(
      h.service.authenticate('not-an-api-key', ['catalog:write']),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });
    expect(h.repository.findActiveByPrefix).not.toHaveBeenCalled();
  });

  it('rejects with AUTH.UNAUTHENTICATED when no active key has the prefix', async () => {
    const h = harness(null);

    await expect(
      h.service.authenticate(RAW_KEY, ['catalog:write']),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });
  });

  it('rejects with AUTH.UNAUTHENTICATED when the secret does not match the stored hash', async () => {
    const h = harness();
    const forged = `sck_0123456789abcdef_${'B'.repeat(43)}`;

    await expect(
      h.service.authenticate(forged, ['catalog:write']),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });
  });

  it('rejects with AUTH.ACCOUNT_SUSPENDED when the owning workspace is not active', async () => {
    const h = harness(storedKey({ isTenantActive: false }));

    await expect(
      h.service.authenticate(RAW_KEY, ['catalog:write']),
    ).rejects.toMatchObject({
      code: 'AUTH.ACCOUNT_SUSPENDED',
      category: 'AUTHORIZATION',
    });
  });

  it('rejects with AUTH.FORBIDDEN when the key lacks a required scope', async () => {
    const h = harness(storedKey({ scopes: ['orders:write'] }));

    await expect(
      h.service.authenticate(RAW_KEY, ['catalog:write']),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
  });

  it('drops stored scopes the server does not recognise from the identity', async () => {
    const h = harness(storedKey({ scopes: ['catalog:write', 'admin:*'] }));

    await expect(
      h.service.authenticate(RAW_KEY, ['catalog:write']),
    ).resolves.toMatchObject({ scopes: ['catalog:write'] });
  });
});
