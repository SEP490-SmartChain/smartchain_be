import { AuthClock } from '../adapters/auth-clock';
import { hashApiKey, readApiKeyPrefix } from '../adapters/api-key-codec';
import type { ApiKeySummary } from '../domain/api-key.types';
import type { AuthPrincipal } from '../domain/auth.types';
import { ApiKeyRepository } from '../repositories/api-key.repository';
import { ApiKeyManagementService } from './api-key-management.service';

const NOW = new Date('2026-09-24T03:00:00.000Z');
const actor: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  actorScope: 'TENANT',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'owner@example.test',
  fullName: 'Seller Owner',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const summary: ApiKeySummary = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Odoo Production',
  keyPrefix: '0123456789abcdef',
  scopes: ['catalog:write'],
  status: 'ACTIVE',
  createdAt: NOW,
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
};

function harness() {
  const repository: jest.Mocked<ApiKeyRepository> = {
    findActiveByPrefix: jest.fn(),
    create: jest.fn().mockResolvedValue(summary),
    list: jest.fn(),
    revoke: jest.fn(),
    markUsed: jest.fn(),
  };
  const clock = { now: () => NOW } as AuthClock;
  return {
    repository,
    service: new ApiKeyManagementService(repository, clock),
  };
}

describe('ApiKeyManagementService.issueKey', () => {
  it('binds a dedicated notification key to the current Owner without storing a login credential', async () => {
    const h = harness();
    await h.service.issueKey(actor, {
      name: 'Receiving email',
      scopes: ['notifications:deliver'],
    });
    expect(h.repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: actor.tenantId,
        notificationOwnerUserId: actor.userId,
        scopes: ['notifications:deliver'],
      }),
    );
  });
  it('rejects mixing notification delivery with order intake', async () => {
    const h = harness();
    await expect(
      h.service.issueKey(actor, {
        name: 'Mixed key',
        scopes: ['notifications:deliver', 'orders:write'],
      }),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(h.repository.create).not.toHaveBeenCalled();
  });
  it('stores only the prefix and hash of a new key and returns the raw key once', async () => {
    const h = harness();

    const result = await h.service.issueKey(actor, {
      name: 'Odoo Production',
      scopes: ['catalog:write'],
      expiresInDays: 30,
    });

    expect(result.apiKey).toBe(summary);
    expect(result.rawKey).toMatch(/^orca_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(h.repository.create).toHaveBeenCalledWith({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      name: 'Odoo Production',
      keyPrefix: readApiKeyPrefix(result.rawKey),
      keyHash: hashApiKey(result.rawKey),
      scopes: ['catalog:write'],
      expiresAt: new Date('2026-10-24T03:00:00.000Z'),
      now: NOW,
    });
  });

  it('creates a key that never expires when no expiry is chosen', async () => {
    const h = harness();

    await h.service.issueKey(actor, {
      name: 'Website',
      scopes: ['catalog:write'],
    });

    expect(h.repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ expiresAt: null }),
    );
  });

  it('rejects with AUTH.FORBIDDEN without touching storage when the actor has no workspace', async () => {
    const h = harness();

    await expect(
      h.service.issueKey(
        { ...actor, tenantId: null },
        { name: 'Website', scopes: ['catalog:write'] },
      ),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(h.repository.create).not.toHaveBeenCalled();
  });
});

describe('ApiKeyManagementService.listKeys', () => {
  it('lists keys of the actor workspace with the current time for status', async () => {
    const h = harness();
    const page = {
      items: [summary],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    h.repository.list.mockResolvedValue(page);

    await expect(h.service.listKeys(actor, { limit: 20 })).resolves.toBe(page);
    expect(h.repository.list).toHaveBeenCalledWith(
      actor.tenantId,
      { limit: 20 },
      NOW,
    );
  });
});

describe('ApiKeyManagementService.revokeKey', () => {
  it('returns the revoked key', async () => {
    const h = harness();
    const revoked = { ...summary, status: 'REVOKED' as const, revokedAt: NOW };
    h.repository.revoke.mockResolvedValue({
      status: 'REVOKED',
      apiKey: revoked,
    });

    await expect(h.service.revokeKey(actor, summary.id)).resolves.toBe(revoked);
    expect(h.repository.revoke).toHaveBeenCalledWith({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      id: summary.id,
      now: NOW,
    });
  });

  it('rejects with IAM.API_KEY_NOT_FOUND when the key is not in the workspace', async () => {
    const h = harness();
    h.repository.revoke.mockResolvedValue({ status: 'NOT_FOUND' });

    await expect(h.service.revokeKey(actor, summary.id)).rejects.toMatchObject({
      code: 'IAM.API_KEY_NOT_FOUND',
      category: 'NOT_FOUND',
    });
  });

  it('rejects with IAM.API_KEY_ALREADY_REVOKED when the key was revoked before', async () => {
    const h = harness();
    h.repository.revoke.mockResolvedValue({ status: 'ALREADY_REVOKED' });

    await expect(h.service.revokeKey(actor, summary.id)).rejects.toMatchObject({
      code: 'IAM.API_KEY_ALREADY_REVOKED',
      category: 'CONFLICT',
    });
  });
});
