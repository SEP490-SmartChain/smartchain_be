import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import type { AuthPrincipal, AuthRole } from '@orca/iam';

import { CommercialUsageService } from './commercial-usage.service';

const tenantId = '00000001-0000-4000-8000-000000000001';
const contractId = '00000002-0000-4000-8000-000000000001';
const planId = '00000003-0000-4000-8000-000000000001';
function actor(role: AuthRole): AuthPrincipal {
  return {
    userId: '00000004-0000-4000-8000-000000000001',
    sessionId: '00000005-0000-4000-8000-000000000001',
    tenantId: role.startsWith('SELLER_') ? tenantId : null,
    actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    email: 'owner@example.test',
    fullName: 'Synthetic Owner',
    phone: null,
    avatarUrl: null,
  };
}
function fixture() {
  let action = '';
  const plan = {
    id: planId,
    versionNo: 1,
    orcaPlan: { name: 'Basic', code: 'BASIC' },
    monthlyFeeVnd: new Prisma.Decimal(4000000),
    warehouseAllowance: 1,
    salesOrderAllowance: 500,
    storageAllowanceM3: new Prisma.Decimal(1),
    includedServices: ['Mô tả gói hiện tại'],
  };
  const orders = jest.fn(async () => {
    if (action !== 'contract.read') throw new Error('Wrong quota row context');
    return 3;
  });
  const tx = {
    tenant: {
      findUnique: jest.fn(async () => ({
        currentContractId: contractId,
        serviceStatus: 'PENDING_ACTIVATION',
      })),
    },
    sellerContract: {
      findUnique: jest.fn(
        async (): Promise<Record<string, unknown> | null> => ({
          id: contractId,
          planVersionId: planId,
          asnWarehouseSelection: null,
        }),
      ),
    },
    sellerPlanChange: {
      findMany: jest.fn(
        async (): Promise<
          {
            id: string;
            status: string;
            effectiveOn: Date;
            planVersionId: string;
            asnWarehouseSelection?: unknown;
          }[]
        > => [],
      ),
      findFirst: jest.fn(
        async (): Promise<{
          planVersionId: string;
          asnWarehouseSelection?: unknown;
        } | null> => null,
      ),
    },
    warehouse: {
      findMany: jest.fn(
        async (): Promise<
          {
            id: string;
            code: string;
            name: string;
            status: string;
            deletedAt: Date | null;
          }[]
        > => [],
      ),
    },
    servicePlanVersion: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
        if (action !== 'tariff.read') return null;
        const includedServices =
          where.id === plan.id
            ? plan.includedServices
            : {
                planServiceDisplay: {
                  version: 1,
                  selections: [
                    {
                      code: 'STORAGE_M3_DAY',
                      labelVi: 'Lưu kho bản đã áp dụng',
                      labelEn: 'Applied storage label',
                    },
                  ],
                },
              };
        return { ...plan, id: where.id, includedServices };
      }),
    },
    order: { count: orders },
    $queryRaw: jest.fn(
      async (sql: TemplateStringsArray, ...values: unknown[]) => {
        if (sql.join('').includes("set_config('app.orca_action'")) {
          const nextAction = values[7];
          if (typeof nextAction !== 'string')
            throw new Error('Missing database action');
          action = nextAction;
          return [];
        }
        if (action !== 'contract.read')
          throw new Error('Wrong quota aggregate context');
        return [
          {
            warehouses: 1n,
            known_volume_m3: new Prisma.Decimal('0.25'),
            unknown_volume_positions: 0n,
          },
        ];
      },
    ),
  };
  const withOrcaActor = jest.fn(
    async (
      context: OrcaDatabaseContext,
      work: (transaction: PrismaTypes.TransactionClient) => Promise<unknown>,
    ) => {
      action = context.action;
      return work(tx as unknown as PrismaTypes.TransactionClient);
    },
  );
  const service = new CommercialUsageService(
    {
      withOrcaActor,
    } as unknown as PrismaService,
    { now: () => new Date('2026-09-30T17:00:00Z') },
  );
  return { service, orders, tx, withOrcaActor };
}
describe('CommercialUsageService', () => {
  it('uses the same Vietnam month for usage and applied plan at the cycle boundary', async () => {
    const { service, tx, orders } = fixture();
    const result = await service.get(actor('SELLER_OWNER'));
    expect(result.usage).toMatchObject({
      periodFrom: '2026-10-01',
      periodToExclusive: '2026-11-01',
    });
    expect(result.plan?.includedServiceLabels).toEqual([
      { labelVi: 'Mô tả gói hiện tại', labelEn: 'Mô tả gói hiện tại' },
    ]);
    expect(orders).toHaveBeenCalledWith({
      where: {
        tenantId,
        kind: 'SALES',
        createdAt: {
          gte: new Date('2026-09-30T17:00:00Z'),
          lt: new Date('2026-10-31T17:00:00Z'),
        },
      },
    });
    expect(tx.sellerPlanChange.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId,
          contractId,
          status: 'APPLIED',
          effectiveOn: { lte: new Date('2026-10-01') },
        },
      }),
    );
  });
  it('keeps the effective applied plan even when it falls outside the latest 20 history entries', async () => {
    const { service, tx } = fixture();
    const effectivePlanId = '00000009-0000-4000-8000-000000000001';
    tx.sellerPlanChange.findMany.mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => ({
        id: `rejected-${index}`,
        status: 'REJECTED',
        effectiveOn: new Date('2026-10-01'),
        planVersionId: planId,
      })),
    );
    tx.sellerPlanChange.findFirst.mockResolvedValue({
      planVersionId: effectivePlanId,
    });

    const result = await service.get(actor('SELLER_OWNER'));

    expect(result.plan?.id).toBe(effectivePlanId);
    expect(result.plan?.includedServiceLabels).toEqual([
      { labelVi: 'Lưu kho bản đã áp dụng', labelEn: 'Applied storage label' },
    ]);
    expect(result.changes).toHaveLength(20);
    expect(tx.sellerPlanChange.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId,
          contractId,
          status: 'APPLIED',
          effectiveOn: { lte: expect.any(Date) },
        },
      }),
    );
  });
  it.each(['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] as AuthRole[])(
    'returns effective plan and scoped aggregate usage for %s',
    async (role) => {
      const { service, orders, tx } = fixture();

      const result = await service.get(actor(role), tenantId);

      expect(result.plan).toMatchObject({
        id: planId,
        code: 'BASIC',
        monthlyFeeVnd: '4000000',
        salesOrderAllowance: 500,
      });
      expect(result.usage).toMatchObject({
        salesOrdersCreated: 3,
        occupiedWarehouses: 1,
        knownStockVolumeM3: '0.25',
        storageUsageComplete: true,
      });
      expect(orders).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ tenantId, kind: 'SALES' }),
        }),
      );
      expect(tx.$queryRaw.mock.calls.at(-1)?.slice(1)).toEqual([tenantId]);
    },
  );
  it.each([
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
  ] as AuthRole[])(
    'denies financial quota projection to %s before querying',
    async (role) => {
      const { service, withOrcaActor } = fixture();

      await expect(service.get(actor(role), tenantId)).rejects.toMatchObject({
        code: 'AUTH.FORBIDDEN',
      });

      expect(withOrcaActor).not.toHaveBeenCalled();
    },
  );
  it('keeps the authenticated Owner tenant when a foreign target is supplied', async () => {
    const { service, withOrcaActor } = fixture();

    const result = await service.get(
      actor('SELLER_OWNER'),
      '00000006-0000-4000-8000-000000000001',
    );

    expect(result.tenantId).toBe(tenantId);
    expect(withOrcaActor.mock.calls[0]?.[0]).toMatchObject({
      tenantId,
      actorScope: 'TENANT',
    });
  });

  it('projects effective selectedWarehouses for Owner/Admin from APPLIED change or contract and omits them for Accountant', async () => {
    const wh1 = '00000400-0000-4000-8000-000000000001';
    const wh2 = '00000400-0000-4000-8000-000000000002';
    const { service, tx } = fixture();
    tx.sellerContract.findUnique.mockResolvedValue({
      id: contractId,
      planVersionId: planId,
      asnWarehouseSelection: { version: 1, warehouseIds: [wh1] },
    });
    tx.sellerPlanChange.findFirst.mockResolvedValue({
      planVersionId: planId,
      asnWarehouseSelection: { version: 1, warehouseIds: [wh1, wh2] },
    });
    tx.warehouse.findMany.mockResolvedValue([
      {
        id: wh1,
        code: 'HN',
        name: 'Ha Noi',
        status: 'ACTIVE',
        deletedAt: null,
      },
      {
        id: wh2,
        code: 'HCM',
        name: 'Ho Chi Minh',
        status: 'INACTIVE',
        deletedAt: null,
      },
    ]);

    const ownerQuota = await service.get(actor('SELLER_OWNER'));
    expect(ownerQuota.selectedWarehouses).toEqual([
      { id: wh1, code: 'HN', name: 'Ha Noi', isActive: true },
      { id: wh2, code: 'HCM', name: 'Ho Chi Minh', isActive: false },
    ]);

    tx.warehouse.findMany.mockClear();
    const accountantQuota = await service.get(
      actor('ORCA_ACCOUNTANT'),
      tenantId,
    );
    expect(accountantQuota).not.toHaveProperty('selectedWarehouses');
    expect(tx.warehouse.findMany).not.toHaveBeenCalled();
  });
});
