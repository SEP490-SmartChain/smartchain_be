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

describe('PackingService sellerId filtering', () => {
  const sellerId = '00000000-0000-4000-8000-000000000077';

  it('applies tenantId filter on list and detail when sellerId is provided', async () => {
    const f = fixture([]);
    await f.service.list(context, undefined, false, sellerId);
    expect(f.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ warehouseId, tenantId: sellerId }),
      }),
    );

    f.findFirst.mockResolvedValueOnce({
      ...parcel,
      status: 'PICKED',
      items: [],
      orcaPackingRecordFulfillmentOrderId: [],
      shipments: [],
    });
    f.raw.mockResolvedValueOnce([{ allowed: true }]).mockResolvedValueOnce([
      {
        id: '00000000-0000-4000-8000-000000000005',
        status: 'ALLOCATED',
        ready: true,
        code: 'ORCA-SELLER-01',
        recipientName: 'Synthetic recipient',
        recipientPhone: '0900000000',
        recipientAddress: 'Synthetic address',
      },
    ]);
    await f.service.detail(context, parcel.id, false, sellerId);
    expect(f.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: parcel.id,
          warehouseId,
          tenantId: sellerId,
        }),
      }),
    );
  });

  it('filters handover shipments and manifests by sellerId when supplied and omits filter when undefined', async () => {
    const shipmentFindMany = jest.fn().mockResolvedValue([]);
    const manifestFindMany = jest.fn().mockResolvedValue([]);
    const raw = jest.fn().mockResolvedValue([{ allowed: true }]);
    const tx = {
      shipment: { findMany: shipmentFindMany },
      manifest: { findMany: manifestFindMany },
      $queryRaw: raw,
    } as unknown as Prisma.TransactionClient;
    const db = {
      withOrcaActor: jest.fn(
        (
          _ctx: OrcaDatabaseContext,
          run: (client: Prisma.TransactionClient) => Promise<unknown>,
        ) => run(tx),
      ),
    } as unknown as PrismaService;
    const service = new PackingService(db);

    await service.handoverOptions(
      { ...context, action: 'handover.read' },
      undefined,
      undefined,
      false,
      sellerId,
    );
    expect(shipmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ warehouseId, tenantId: sellerId }),
      }),
    );
    expect(manifestFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          warehouseId,
          orcaManifestShipmentManifestId: { some: { tenantId: sellerId } },
        }),
      }),
    );

    shipmentFindMany.mockClear();
    manifestFindMany.mockClear();

    await service.handoverOptions(
      { ...context, action: 'handover.read' },
      undefined,
      undefined,
      false,
    );
    const shipmentWhere = shipmentFindMany.mock.calls[0]?.[0]?.where;
    const manifestWhere = manifestFindMany.mock.calls[0]?.[0]?.where;
    expect('tenantId' in shipmentWhere).toBe(false);
    expect('orcaManifestShipmentManifestId' in manifestWhere).toBe(false);
  });

  it('P2-3: filters manifest shipments to sellerId, sets hasOtherSellerParcels, and blocks mixed-seller sign/evidence/create/remove', async () => {
    const sellerB = '00000000-0000-4000-8000-000000000099';
    const manifestId = '00000000-0000-4000-8000-000000000501';
    const shipmentA = '00000000-0000-4000-8000-000000000601';
    const shipmentB = '00000000-0000-4000-8000-000000000602';
    const mixedManifestRow = {
      id: manifestId,
      manifestCode: 'M-MIXED-01',
      status: 'DRAFT',
      parcelCount: 2,
      carrierAccountId: '00000000-0000-4000-8000-000000000701',
      carrierAckRef: null,
      carrierSignerName: null,
      signedAt: null,
      evidenceKey: null,
      orcaManifestShipmentManifestId: [
        {
          tenantId: sellerId,
          orcaShipment: {
            id: shipmentA,
            trackingNumber: 'TRK-A',
            status: 'LABEL_CREATED',
            pickedUpAt: null,
          },
        },
        {
          tenantId: sellerB,
          orcaShipment: {
            id: shipmentB,
            trackingNumber: 'TRK-B',
            status: 'LABEL_CREATED',
            pickedUpAt: null,
          },
        },
      ],
    };

    const shipmentFindMany = jest.fn().mockResolvedValue([
      {
        id: shipmentB,
        tenantId: sellerB,
        fulfillmentOrderId: 'fo-b',
        carrierAccountId: '00000000-0000-4000-8000-000000000701',
        trackingNumber: 'TRK-B',
        bookingState: 'CONFIRMED',
        active: true,
        direction: 'OUTBOUND',
      },
    ]);
    const manifestFindMany = jest.fn().mockResolvedValue([mixedManifestRow]);
    const manifestFindFirst = jest
      .fn()
      .mockResolvedValue({ status: 'DRAFT', evidenceKey: null });
    const manifestShipmentFindMany = jest.fn().mockResolvedValue([
      { shipmentId: shipmentA, tenantId: sellerId },
      { shipmentId: shipmentB, tenantId: sellerB },
    ]);
    const manifestShipmentFindFirst = jest.fn().mockResolvedValue({
      tenantId: sellerB,
      orcaShipment: { fulfillmentOrderId: 'fo-b' },
    });
    const raw = jest
      .fn()
      .mockImplementation((strings: TemplateStringsArray) => {
        const sql = Array.isArray(strings) ? strings.join('') : String(strings);
        if (sql.includes('fulfillment_operations')) return Promise.resolve([]);
        return Promise.resolve([{ allowed: true }]);
      });
    const tx = {
      shipment: { findMany: shipmentFindMany },
      manifest: { findMany: manifestFindMany, findFirst: manifestFindFirst },
      manifestShipment: {
        findMany: manifestShipmentFindMany,
        findFirst: manifestShipmentFindFirst,
      },
      inventoryOperationRecord: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $queryRaw: raw,
      $executeRaw: jest.fn().mockResolvedValue(1),
    } as unknown as Prisma.TransactionClient;
    const db = {
      withOrcaActor: jest.fn(
        (
          _ctx: OrcaDatabaseContext,
          run: (client: Prisma.TransactionClient) => Promise<unknown>,
        ) => run(tx),
      ),
    } as unknown as PrismaService;
    const service = new PackingService(db);

    const scopedOpts = await service.handoverOptions(
      { ...context, action: 'handover.read' },
      undefined,
      undefined,
      false,
      sellerId,
    );
    expect(scopedOpts.manifests[0]?.hasOtherSellerParcels).toBe(true);
    expect(scopedOpts.manifests[0]?.shipments).toHaveLength(1);
    expect(scopedOpts.manifests[0]?.shipments[0]?.id).toBe(shipmentA);
    expect(scopedOpts.manifests[0]?.parcelCount).toBe(2);

    const unscopedOpts = await service.handoverOptions(
      { ...context, action: 'handover.read' },
      undefined,
      undefined,
      false,
    );
    expect('hasOtherSellerParcels' in (unscopedOpts.manifests[0] ?? {})).toBe(
      false,
    );
    expect(unscopedOpts.manifests[0]?.shipments).toHaveLength(2);

    await expect(
      service.presignEvidence(
        { ...context, action: 'handover.update' },
        manifestId,
        {
          contentType: 'image/jpeg',
          fileSizeBytes: 100,
          sha256: 'a'.repeat(64),
        },
        sellerId,
      ),
    ).rejects.toMatchObject({ code: 'PACK.MIXED_SELLER_MANIFEST' });

    await expect(
      service.confirmEvidence(
        { ...context, action: 'handover.update' },
        manifestId,
        'warehouses/w/manifests/m/photo.jpg',
        sellerId,
      ),
    ).rejects.toMatchObject({ code: 'PACK.MIXED_SELLER_MANIFEST' });

    await expect(
      service.sign(
        { ...context, action: 'handover.update' },
        manifestId,
        {
          operationId: '00000000-0000-4000-8000-000000000801',
          confirmedParcelCount: 2,
          carrierSignerName: 'Shipper',
          carrierAckRef: 'ACK-1',
          evidenceKey: 'warehouses/w/manifests/m/photo.jpg',
        },
        sellerId,
      ),
    ).rejects.toMatchObject({ code: 'PACK.MIXED_SELLER_MANIFEST' });

    await expect(
      service.manifest(
        { ...context, action: 'handover.create' },
        {
          operationId: '00000000-0000-4000-8000-000000000802',
          shipmentIds: [shipmentB],
        },
        sellerId,
      ),
    ).rejects.toMatchObject({ code: 'PACK.SELLER_SCOPE_MISMATCH' });

    await expect(
      service.removeDraftShipment(
        { ...context, action: 'handover.create' },
        manifestId,
        {
          operationId: '00000000-0000-4000-8000-000000000803',
          shipmentId: shipmentB,
        },
        sellerId,
      ),
    ).rejects.toMatchObject({ code: 'PACK.SELLER_SCOPE_MISMATCH' });
  });
});
