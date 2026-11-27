import 'reflect-metadata';

import { PrismaService, type OrcaRlsContext } from '@orca/db';

import { PrismaAsnRepository } from './prisma-asn.repository';

const tenantId = '10000000-0000-4000-8000-000000000001';
const id = '10000000-0000-4000-8000-000000000002';
const context: OrcaRlsContext = {
  actorScope: 'TENANT',
  tenantId,
  sellerUserId: id,
  action: 'asn.create',
};
function fixture(serviceStatus = 'ACTIVE') {
  const row = {
    id,
    tenantId,
    warehouseId: id,
    asnCode: 'ASN-TEST',
    status: 'DRAFT',
    version: 1,
    cartonCount: 1,
    cartonLabelRefs: [],
    submittedVersion: null,
    expectedArrivalAt: null,
    arrivedAt: null,
    orcaInboundReceipts: [],
    orcaInboundLineInboundShipmentId: [],
  };
  const scopeRow = {
    mode: 'LEGACY',
    warehouseIds: null as string[] | null,
    warehouseAllowance: 3 as number | null,
  };
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async (sql: TemplateStringsArray) => {
      const text = sql.join('');
      if (text.includes('orca_asn_warehouse_scope')) return [scopeRow];
      if (text.includes('orca_asn_warehouse_quota')) {
        return [
          {
            warehouseId: id,
            warehouseAllowance: 3,
            occupiedWarehouseCount: 0,
            projectedWarehouseCount: 1,
            declaredVolumeM3: '1',
          },
        ];
      }
      if (text.includes('orca_asn_warehouse_storage_capacity')) {
        return [{ warehouseId: id, availableVolumeM3: '5' }];
      }
      return [{ id, available: true }];
    }),
    tenant: {
      findUnique: jest.fn(async () => ({
        status: 'ACTIVE',
        deletedAt: null,
        serviceStatus,
      })),
    },
    warehouse: {
      findFirst: jest.fn(async () => ({ id })),
      findMany: jest.fn(async () => [
        { id, code: 'WH-01', name: 'Warehouse 1' },
      ]),
    },
    product: { findMany: jest.fn(async () => [{ id }]) },
    inboundShipment: {
      findFirst: jest.fn(async () => null),
      findUniqueOrThrow: jest.fn(async () => row),
      create: jest.fn(async () => row),
      update: jest.fn(async () => row),
    },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const db = {
    withOrcaContext: jest.fn(
      async (
        _context: OrcaRlsContext,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  return {
    tx,
    row,
    scopeRow,
    repo: new PrismaAsnRepository(db as unknown as PrismaService),
  };
}
const input = {
  warehouseId: id,
  operationKey: id,
  cartonCount: 1,
  lines: [{ productId: id, declaredQty: 1 }],
};

describe('ASN seller service activation gate', () => {
  it.each(['PENDING_ACTIVATION', 'SUSPENDED', 'CLOSED'])(
    'rejects new draft and submission while service is %s',
    async (status) => {
      const f = fixture(status);
      await expect(f.repo.create(input, context)).rejects.toMatchObject({
        code: 'INBOUND.ASN_SERVICE_NOT_ACTIVE',
        category: 'AUTHORIZATION',
      });
      await expect(
        f.repo.submit(id, 1, { ...context, action: 'asn.update' }),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_SERVICE_NOT_ACTIVE' });
      expect(f.tx.inboundShipment.create).not.toHaveBeenCalled();
      expect(f.tx.inboundShipment.update).not.toHaveBeenCalled();
      expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
      expect(f.tx.warehouse.findFirst).not.toHaveBeenCalled();
    },
  );
  it('creates an ASN and its audit only after rechecking ACTIVE service inside the transaction', async () => {
    const f = fixture();
    await expect(f.repo.create(input, context)).resolves.toMatchObject({
      id,
      tenantId,
      status: 'DRAFT',
    });
    expect(f.tx.tenant.findUnique).toHaveBeenCalledWith({
      where: { id: tenantId },
      select: { status: true, serviceStatus: true, deletedAt: true },
    });
    expect(f.tx.inboundShipment.create).toHaveBeenCalledTimes(1);
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledTimes(1);
  });
  it('allows cancellation of an eligible accepted ASN while service is suspended', async () => {
    const f = fixture('SUSPENDED');
    f.row.status = 'SUBMITTED';
    await f.repo.cancel(
      id,
      { version: 1, reason: 'Cancel inbound' },
      { ...context, action: 'asn.update' },
    );
    expect(f.tx.inboundShipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED' }),
      }),
    );
    expect(f.tx.tenant.findUnique).not.toHaveBeenCalled();
  });
  it('returns already accepted submission on replay without reopening service intake', async () => {
    const f = fixture('SUSPENDED');
    Object.assign(f.row, { status: 'SUBMITTED', submittedVersion: 1 });
    await expect(
      f.repo.submit(id, 1, { ...context, action: 'asn.update' }),
    ).resolves.toMatchObject({ id, status: 'SUBMITTED' });
    expect(f.tx.inboundShipment.update).not.toHaveBeenCalled();
    expect(f.tx.tenant.findUnique).not.toHaveBeenCalled();
  });

  it('scopes warehouseOptions and enforces selected warehouses on create, submit, submitCheck, and storageCapacity', async () => {
    const f = fixture();
    const otherWh = '10000000-0000-4000-8000-000000000099';
    f.scopeRow.mode = 'SELECTED';
    f.scopeRow.warehouseIds = [id];
    f.scopeRow.warehouseAllowance = 1;

    await expect(
      f.repo.warehouseOptions({ limit: 20 }, context),
    ).resolves.toMatchObject({
      items: [{ id, code: 'WH-01', name: 'Warehouse 1' }],
    });
    expect(f.tx.warehouse.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: [id] },
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          deletedAt: null,
        }),
      }),
    );

    await expect(
      f.repo.create({ ...input, warehouseId: otherWh }, context),
    ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_NOT_SELECTED' });

    f.row.warehouseId = otherWh;
    await expect(
      f.repo.submit(id, 1, { ...context, action: 'asn.update' }),
    ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_NOT_SELECTED' });

    await expect(
      f.repo.warehouseStorageCapacity(otherWh, context),
    ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_NOT_SELECTED' });

    f.tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => {
      const text = sql.join('');
      if (text.includes('orca_asn_warehouse_quota')) {
        return [
          {
            warehouseId: otherWh,
            warehouseAllowance: 1,
            occupiedWarehouseCount: 0,
            projectedWarehouseCount: 1,
            declaredVolumeM3: '1',
          },
        ];
      }
      if (text.includes('orca_asn_warehouse_scope')) {
        return [f.scopeRow];
      }
      return [];
    });
    await expect(f.repo.submitCheck(id, context)).rejects.toMatchObject({
      code: 'INBOUND.ASN_WAREHOUSE_NOT_SELECTED',
    });

    f.scopeRow.mode = 'INCONSISTENT';
    f.scopeRow.warehouseIds = null;
    await expect(
      f.repo.warehouseOptions({ limit: 20 }, context),
    ).rejects.toMatchObject({
      code: 'INBOUND.ASN_WAREHOUSE_SELECTION_INVALID',
    });

    f.scopeRow.mode = 'NO_CONTRACT';
    await expect(
      f.repo.warehouseOptions({ limit: 20 }, context),
    ).rejects.toMatchObject({
      code: 'INBOUND.ASN_WAREHOUSE_QUOTA_UNAVAILABLE',
    });
  });
});
