import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';

import { DispatchRepository } from './dispatch.repository';

const tenantId = '11110000-0000-4000-8000-000000000001';
const context = {
  action: 'shipment.read' as const,
  actorScope: 'PLATFORM' as const,
  platformUserId: '11110000-0000-4000-8000-000000000002',
};
function shipmentRow(id: string, createdAt: string) {
  return {
    id,
    tenantId,
    warehouseId: null,
    fulfillmentOrderId: id,
    packingRecordId: null,
    carrierId: id,
    serviceId: id,
    trackingNumber: null,
    bookingState: 'FAILED',
    status: 'BOOKING_PENDING',
    labelUrl: null,
    dispatchSnapshot: null,
    candidateIndex: 0,
    version: 1,
    failureCode: 'DISPATCH.CARRIER_REJECTED',
    createdAt: new Date(createdAt),
  };
}
function fixture(rows: ReturnType<typeof shipmentRow>[]) {
  const findMany = jest.fn(async () => rows);
  const repository = new DispatchRepository({
    withOrcaActor: jest.fn(
      async (_context, action: (tx: unknown) => Promise<unknown>) =>
        action({ shipment: { findMany } }),
    ),
  } as unknown as PrismaService);
  return { repository, findMany };
}

describe('DispatchRepository.list', () => {
  // Shipment ids are random UUIDs, so ordering by id alone shuffled the operator list (regression).
  it('returns newest shipments first with id as a stable tie-break', async () => {
    const { repository, findMany } = fixture([]);

    await repository.list(context, { limit: 10 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 11,
      }),
    );
  });

  it('continues after the cursor row in the same order instead of comparing ids', async () => {
    const cursor = '11110000-0000-4000-8000-0000000000aa';
    const { repository, findMany } = fixture([]);

    await repository.list(context, { limit: 10, cursor });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: { id: cursor }, skip: 1 }),
    );
    expect(findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: expect.anything() }),
      }),
    );
  });

  it('returns the last row of a full page as the next cursor', async () => {
    const rows = [
      shipmentRow(
        '11110000-0000-4000-8000-000000000003',
        '2026-11-11T14:00:00Z',
      ),
      shipmentRow(
        '11110000-0000-4000-8000-000000000004',
        '2026-11-11T13:00:00Z',
      ),
      shipmentRow(
        '11110000-0000-4000-8000-000000000005',
        '2026-11-11T12:00:00Z',
      ),
    ];
    const { repository } = fixture(rows);

    const page = await repository.list(context, { limit: 2 });

    expect(page.items.map((item) => item.id)).toEqual([
      rows[0]?.id,
      rows[1]?.id,
    ]);
    expect(page.pagination).toEqual({
      limit: 2,
      hasNext: true,
      nextCursor: rows[1]?.id,
    });
  });

  it('projects shop, warehouse, COD and carrier-charged shipping fee when includeAmounts is true', async () => {
    const row = {
      ...shipmentRow(
        '11110000-0000-4000-8000-000000000006',
        '2026-11-11T15:00:00Z',
      ),
      direction: 'OUTBOUND' as const,
      chargeableWeightG: 850,
      tenant: { name: 'Shop Minh Anh', slug: 'shop-minh-anh' },
      orcaWarehouse: { code: 'WH-HCM-01', name: 'Kho Thủ Đức' },
      fulfillmentOrder: {
        sequenceNo: 2,
        codAmount: new Prisma.Decimal('250000'),
      },
      codAmountVnd: new Prisma.Decimal('350000'),
      carrierChargedFeeVnd: new Prisma.Decimal('24500'),
      sellerFreightSnapshotVnd: new Prisma.Decimal('22000'),
    };
    const { repository, findMany } = fixture([row]);

    const page = await repository.list(
      context,
      { limit: 10 },
      { includeAmounts: true },
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          codAmountVnd: true,
          carrierChargedFeeVnd: true,
          sellerFreightSnapshotVnd: true,
        }),
      }),
    );
    expect(page.items[0]).toMatchObject({
      tenantName: 'Shop Minh Anh',
      tenantSlug: 'shop-minh-anh',
      warehouseCode: 'WH-HCM-01',
      warehouseName: 'Kho Thủ Đức',
      parcelNo: 2,
      chargeableWeightG: 850,
      codAmountVnd: '350000',
      shippingFeeVnd: '24500',
      shippingFeeSource: 'CARRIER_CHARGED',
    });
  });

  it('omits COD and shipping fees when includeAmounts is false', async () => {
    const row = {
      ...shipmentRow(
        '11110000-0000-4000-8000-000000000007',
        '2026-11-11T16:00:00Z',
      ),
      tenant: { name: 'Shop Minh Anh', slug: 'shop-minh-anh' },
      codAmountVnd: new Prisma.Decimal('350000'),
      carrierChargedFeeVnd: new Prisma.Decimal('24500'),
      sellerFreightSnapshotVnd: new Prisma.Decimal('22000'),
    };
    const { repository, findMany } = fixture([row]);

    const page = await repository.list(
      context,
      { limit: 10 },
      { includeAmounts: false },
    );

    expect(findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ codAmountVnd: true }),
      }),
    );
    expect(findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ carrierChargedFeeVnd: true }),
      }),
    );
    expect(findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ sellerFreightSnapshotVnd: true }),
      }),
    );
    expect(page.items[0]).toMatchObject({
      tenantName: 'Shop Minh Anh',
      codAmountVnd: null,
      shippingFeeVnd: null,
      shippingFeeSource: null,
    });
  });
});
