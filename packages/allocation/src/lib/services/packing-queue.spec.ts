import 'reflect-metadata';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import { PackingService } from './packing.service';

const warehouseId = '00000000-0000-4000-8000-000000000001';
const context: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000002',
  warehouseId,
  action: 'packing.read',
};
const parcel = {
  id: '00000000-0000-4000-8000-000000000003',
  status: 'PICKED',
  version: 1,
  sequenceNo: 1,
};

function fixture(rows = [parcel], allowed = true) {
  const findMany = jest.fn().mockResolvedValue(rows);
  const findFirst = jest.fn();
  const productFindMany = jest.fn().mockResolvedValue([]);
  const raw = jest.fn().mockResolvedValue([{ allowed }]);
  const tx = {
    fulfillmentOrder: { findMany, findFirst },
    product: { findMany: productFindMany },
    $queryRaw: raw,
  } as unknown as Prisma.TransactionClient;
  const db = {
    withOrcaActor: jest.fn(
      (
        _context: OrcaDatabaseContext,
        run: (client: Prisma.TransactionClient) => Promise<unknown>,
      ) => run(tx),
    ),
  } as unknown as PrismaService;
  return { service: new PackingService(db), findMany, findFirst, raw };
}

describe('PackingService.list', () => {
  it('returns real order codes for identical parcel sequences without parent PII or money', async () => {
    const second = { ...parcel, id: '00000000-0000-4000-8000-000000000004' };
    const f = fixture([parcel, second]);
    const parent = {
      id: '00000000-0000-4000-8000-000000000005',
      status: 'ALLOCATED',
      ready: true,
      recipientName: 'Synthetic recipient',
      recipientPhone: '0900000000',
      recipientAddress: 'Synthetic address',
    };
    f.raw
      .mockResolvedValueOnce([{ allowed: true }])
      .mockResolvedValueOnce([{ ...parent, code: 'ORDER-A' }])
      .mockResolvedValueOnce([{ ...parent, code: 'ORDER-B' }]);

    const result = await f.service.list(context);

    expect(result).toEqual({
      items: [
        { ...parcel, orderCode: 'ORDER-A' },
        { ...second, orderCode: 'ORDER-B' },
      ],
      nextCursor: null,
    });
    expect(f.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ warehouseId }),
        select: { id: true, status: true, version: true, sequenceNo: true },
      }),
    );
    expect(f.raw.mock.calls[1]?.slice(1)).toEqual([parcel.id, false]);
    expect(f.raw.mock.calls[2]?.slice(1)).toEqual([second.id, false]);
  });

  it('projects only the visible 50 parcels and preserves the continuation cursor', async () => {
    const rows = Array.from({ length: 51 }, (_, index) => ({
      ...parcel,
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    }));
    const f = fixture(rows);
    f.raw.mockResolvedValue([{ code: 'ORDER', allowed: true }]);

    const result = await f.service.list(context, parcel.id);

    expect(result.items).toHaveLength(50);
    expect(result.items[49]).toEqual({ ...rows[49], orderCode: 'ORDER' });
    expect(result.nextCursor).toBe(rows[49]?.id);
    expect(f.raw).toHaveBeenCalledTimes(51);
    expect(f.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { gt: parcel.id }, warehouseId }),
        take: 51,
      }),
    );
  });

  it('rejects revoked warehouse authority before reading queue or parent data', async () => {
    const f = fixture([parcel], false);

    await expect(f.service.list(context)).rejects.toMatchObject({
      code: 'PACK.FORBIDDEN',
    });

    expect(f.findMany).not.toHaveBeenCalled();
    expect(f.raw).toHaveBeenCalledTimes(1);
  });

  it('rejects an inaccessible parent instead of returning an unidentified parcel', async () => {
    const f = fixture();
    f.raw.mockResolvedValueOnce([{ allowed: true }]).mockResolvedValueOnce([]);

    await expect(f.service.list(context)).rejects.toMatchObject({
      code: 'PACK.NOT_FOUND',
    });
  });

  it('includes non-financial dispatchHold metadata when includeDisplay is enabled', async () => {
    const second = {
      ...parcel,
      id: '00000000-0000-4000-8000-000000000004',
      status: 'PACKED',
    };
    const third = {
      ...parcel,
      id: '00000000-0000-4000-8000-000000000006',
      status: 'PACKED',
    };
    const f = fixture([parcel, second, third]);
    const parent = {
      id: '00000000-0000-4000-8000-000000000005',
      status: 'ALLOCATED',
      ready: true,
      recipientName: 'Synthetic recipient',
      recipientPhone: '0900000000',
      recipientAddress: 'Synthetic address',
    };
    f.raw
      .mockResolvedValueOnce([{ allowed: true }])
      .mockResolvedValueOnce([
        {
          fulfillmentOrderId: second.id,
          dispatchHold: 'SELLER_FREIGHT_REVIEW',
        },
        {
          fulfillmentOrderId: third.id,
          dispatchHold: 'SELLER_COD_APPROVAL',
        },
      ])
      .mockResolvedValueOnce([{ ...parent, code: 'ORDER-A' }])
      .mockResolvedValueOnce([{ ...parent, code: 'ORDER-B' }])
      .mockResolvedValueOnce([{ ...parent, code: 'ORDER-C' }]);

    const result = await f.service.list(context, undefined, true);

    expect(result).toEqual({
      items: [
        { ...parcel, orderCode: 'ORDER-A', dispatchHold: null },
        {
          ...second,
          orderCode: 'ORDER-B',
          dispatchHold: 'SELLER_FREIGHT_REVIEW',
        },
        {
          ...third,
          orderCode: 'ORDER-C',
          dispatchHold: 'SELLER_COD_APPROVAL',
        },
      ],
      nextCursor: null,
    });
    expect(f.raw.mock.calls[1]?.slice(1)).toEqual([
      [parcel.id, second.id, third.id],
    ]);
  });
});

describe('PackingService.detail', () => {
  it('omits dispatchHold by default and includes it when includeDisplay is enabled', async () => {
    const parent = {
      id: '00000000-0000-4000-8000-000000000005',
      status: 'ALLOCATED',
      ready: true,
      code: 'ORCA-HOLD-01',
      recipientName: 'Synthetic recipient',
      recipientPhone: '0900000000',
      recipientAddress: 'Synthetic address',
    };
    const row = {
      ...parcel,
      status: 'PACKED',
      items: [],
      orcaPackingRecordFulfillmentOrderId: [],
      shipments: [],
    };

    const legacy = fixture();
    legacy.findFirst.mockResolvedValueOnce(row);
    legacy.raw
      .mockResolvedValueOnce([{ allowed: true }])
      .mockResolvedValueOnce([parent]);
    const legacyDetail = await legacy.service.detail(context, parcel.id);
    expect('dispatchHold' in legacyDetail).toBe(false);

    const v2 = fixture();
    v2.findFirst.mockResolvedValueOnce(row);
    v2.raw
      .mockResolvedValueOnce([{ allowed: true }])
      .mockResolvedValueOnce([parent])
      .mockResolvedValueOnce([
        {
          fulfillmentOrderId: parcel.id,
          dispatchHold: 'SELLER_FREIGHT_REVIEW',
        },
      ]);
    const v2Detail = await v2.service.detail(context, parcel.id, true);
    expect(v2Detail.dispatchHold).toBe('SELLER_FREIGHT_REVIEW');
  });
});
