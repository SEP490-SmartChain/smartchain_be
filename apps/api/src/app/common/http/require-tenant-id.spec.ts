import 'reflect-metadata';

import type { AuthPrincipal } from '@smartchain/iam';

import { requireTenantId } from './require-tenant-id';

const principal: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['TENANT_ADMIN'],
  permissions: [],
};

describe('requireTenantId', () => {
  it('returns the tenant id of a workspace principal', () => {
    expect(requireTenantId(principal)).toBe(principal.tenantId);
  });

  it('rejects with AUTH.FORBIDDEN when the principal has no tenant workspace', () => {
    expect(() =>
      requireTenantId({ ...principal, tenantId: null, actorScope: 'PLATFORM' }),
    ).toThrow(
      expect.objectContaining({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        messageKey: 'common.forbidden',
      }),
    );
  });
});
