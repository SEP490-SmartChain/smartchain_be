import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal, AuthRole } from '@orca/iam';

import {
  ServiceTariffService,
  servicePriceLine,
} from './service-tariff.service';

const id = '00000000-0000-4000-8000-000000000001';
function actor(role: AuthRole): AuthPrincipal {
  return {
    userId: id,
    sessionId: id,
    actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER') ? id : null,
    roles: [role],
    permissions: [],
    email: 'synthetic@example.test',
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
  };
}
describe('ServiceTariffService authorization', () => {
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
  ] as AuthRole[])('denies %s before reading service prices', async (role) => {
    const db = new PrismaService();
    const read = jest.spyOn(db, 'withOrcaContext');
    await expect(
      new ServiceTariffService(db).list(actor(role), { limit: 20 }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(read).not.toHaveBeenCalled();
  });
  it('denies a mixed scope even if an Admin role is present', async () => {
    const db = new PrismaService();
    const read = jest.spyOn(db, 'withOrcaContext');
    await expect(
      new ServiceTariffService(db).list(
        { ...actor('ORCA_ADMIN'), roles: ['ORCA_ADMIN', 'SELLER_OWNER'] },
        { limit: 20 },
      ),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(read).not.toHaveBeenCalled();
  });
});
describe('servicePriceLine', () => {
  const line = {
    id,
    tariffVersionId: id,
    feeType: 'INBOUND_CARTON',
    unit: 'CARTON',
    lowerBound: new Prisma.Decimal(0),
    upperBound: null,
    unitPriceVnd: new Prisma.Decimal('99999999999999999999'),
    roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };
  it('retains VND precision when mapping database lines', () => {
    expect(servicePriceLine(line).unitPriceVnd).toBe('99999999999999999999');
  });
  it('rejects unsupported rounding instead of silently rounding a historical price', () => {
    expect(() => servicePriceLine({ ...line, roundingPolicy: {} })).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.TARIFF_ROUNDING_UNAVAILABLE',
      }),
    );
  });
});
