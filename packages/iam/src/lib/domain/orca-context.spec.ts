import 'reflect-metadata';
import type { AuthPrincipal } from './auth.types';
import { buildOrcaContext } from './orca-context';

describe('buildOrcaContext', () => {
  const tenantPrincipal: AuthPrincipal = {
    userId: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    sessionId: '33333333-3333-4333-8333-333333333333',
    actorScope: 'TENANT',
    email: 'owner@shopa.test',
    fullName: 'Shop A Owner',
    phone: null,
    avatarUrl: null,
    roles: ['SELLER_OWNER'],
    permissions: [],
  };

  const platformPrincipal: AuthPrincipal = {
    userId: '44444444-4444-4444-8444-444444444444',
    tenantId: null,
    sessionId: '55555555-5555-4555-8555-555555555555',
    actorScope: 'PLATFORM',
    email: 'admin@orca.test',
    fullName: 'Platform Admin',
    phone: null,
    avatarUrl: null,
    roles: ['ORCA_ADMIN'],
    permissions: [],
  };

  it('builds a valid TENANT context from a tenant principal', () => {
    const ctx = buildOrcaContext(tenantPrincipal, 'inventory.read');
    expect(ctx).toEqual({
      actorScope: 'TENANT',
      sellerUserId: tenantPrincipal.userId,
      tenantId: tenantPrincipal.tenantId,
      action: 'inventory.read',
    });
  });

  it('includes optional warehouseId in TENANT context when supplied', () => {
    const ctx = buildOrcaContext(tenantPrincipal, 'inventory.read', {
      warehouseId: '66666666-6666-4666-8666-666666666666',
    });
    expect(ctx).toEqual({
      actorScope: 'TENANT',
      sellerUserId: tenantPrincipal.userId,
      tenantId: tenantPrincipal.tenantId,
      warehouseId: '66666666-6666-4666-8666-666666666666',
      action: 'inventory.read',
    });
  });

  it('throws when tenant principal has null or missing tenantId', () => {
    const invalidTenantPrincipal: AuthPrincipal = {
      ...tenantPrincipal,
      tenantId: null,
    };
    expect(() =>
      buildOrcaContext(invalidTenantPrincipal, 'inventory.read'),
    ).toThrow('Tenant ID is required for TENANT actor scope');
  });

  it('builds a valid PLATFORM context from a platform principal without sellerUserId', () => {
    const ctx = buildOrcaContext(platformPrincipal, 'warehouse.read');
    expect(ctx).toEqual({
      actorScope: 'PLATFORM',
      platformUserId: platformPrincipal.userId,
      action: 'warehouse.read',
    });
    expect(ctx.sellerUserId).toBeUndefined();
  });

  it('includes optional tenantId and warehouseId for PLATFORM principal when operating on behalf of a tenant', () => {
    const ctx = buildOrcaContext(platformPrincipal, 'inventory.read', {
      tenantId: '22222222-2222-4222-8222-222222222222',
      warehouseId: '66666666-6666-4666-8666-666666666666',
    });
    expect(ctx).toEqual({
      actorScope: 'PLATFORM',
      platformUserId: platformPrincipal.userId,
      tenantId: '22222222-2222-4222-8222-222222222222',
      warehouseId: '66666666-6666-4666-8666-666666666666',
      action: 'inventory.read',
    });
  });

  it('rejects invalid action formats via validateOrcaRlsContext', () => {
    expect(() =>
      buildOrcaContext(tenantPrincipal, 'invalid_action' as any),
    ).toThrow('Invalid action');
  });

  it('rejects missing principal', () => {
    expect(() =>
      buildOrcaContext(undefined as unknown as AuthPrincipal, 'inventory.read'),
    ).toThrow('Authenticated principal is required');
  });
});
