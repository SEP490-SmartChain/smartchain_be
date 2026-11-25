import 'reflect-metadata';
import { TrackingService } from './tracking.service';
import { TrackingQueryDto } from '../dto/tracking-query.dto';
import type { PrismaService, OrcaDatabaseContext } from '@orca/db';

const tenantId = '11111111-1111-4111-8111-111111111111';
const shipmentId = '22222222-2222-4222-8222-222222222222';
const context: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  sellerUserId: tenantId,
  tenantId,
  action: 'shipment.read',
};

function setup() {
  const tx = {
    shipment: {
      findFirst: jest.fn().mockResolvedValue({ id: shipmentId, tenantId }),
    },
    trackingEvent: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const db = {
    withOrcaActor: jest.fn(
      (
        _context: OrcaDatabaseContext,
        operation: (value: typeof tx) => unknown,
      ) => operation(tx),
    ),
  };
  return {
    service: new TrackingService(db as unknown as PrismaService),
    tx,
    db,
  };
}

describe('TrackingService.timeline', () => {
  it('denies a missing or foreign scoped shipment before querying any events', async () => {
    const { service, tx } = setup();
    tx.shipment.findFirst.mockResolvedValue(null);
    await expect(
      service.timeline(context, shipmentId, new TrackingQueryDto()),
    ).rejects.toMatchObject({ code: 'TRACKING.SHIPMENT_NOT_FOUND' });
    expect(tx.trackingEvent.findMany).not.toHaveBeenCalled();
  });

  it('restricts rows/cursor to the owning shipment and projects no PII or financial fields', async () => {
    const { service, tx, db } = setup();
    await service.timeline(context, shipmentId, new TrackingQueryDto());
    expect(db.withOrcaActor).toHaveBeenCalledWith(
      context,
      expect.any(Function),
    );
    expect(tx.shipment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: shipmentId, tenantId } }),
    );
    expect(tx.trackingEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { shipmentId, tenantId },
        take: 51,
        select: {
          id: true,
          eventCode: true,
          standardStatus: true,
          eventTime: true,
          isApplied: true,
          ignoreReason: true,
          reasonCode: true,
          hubCode: true,
          hubName: true,
          attemptNo: true,
          weightGram: true,
          courier: {
            select: {
              externalCode: true,
              displayName: true,
              phoneMasked: true,
              vehiclePlate: true,
            },
          },
        },
      }),
    );
    const query = new TrackingQueryDto();
    query.cursor = '33333333-3333-4333-8333-333333333333';
    tx.trackingEvent.findFirst.mockResolvedValue(null);
    await expect(
      service.timeline(context, shipmentId, query),
    ).rejects.toMatchObject({ code: 'TRACKING.INVALID_CURSOR' });
  });

  it('bounds the page and returns a stable continuation cursor', async () => {
    const { service, tx } = setup();
    const item = {
      id: 'event-a',
      eventCode: 'delivered',
      standardStatus: 'DELIVERED',
      eventTime: new Date(),
      isApplied: true,
      ignoreReason: null,
    };
    tx.trackingEvent.findMany.mockResolvedValue([
      item,
      { ...item, id: 'event-b' },
    ]);
    const query = new TrackingQueryDto();
    query.limit = 1;
    await expect(service.timeline(context, shipmentId, query)).resolves.toEqual(
      {
        items: [item],
        pagination: { limit: 1, hasNext: true, nextCursor: 'event-a' },
      },
    );
  });
});
