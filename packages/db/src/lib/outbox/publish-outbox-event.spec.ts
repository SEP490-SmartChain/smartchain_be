import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  publishOutboxEvent,
  type PublishOutboxEventInput,
} from './publish-outbox-event';

describe('Transactional shipment publisher validation', () => {
  const payload = () => ({
    shipmentId: randomUUID(),
    fulfillmentOrderId: randomUUID(),
    orderId: randomUUID(),
    carrierCode: 'GHN',
    externalEventId: 'partner-1',
    eventTime: '2026-10-07T00:00:00Z',
    previousStatus: 'PICKED_UP',
    status: 'IN_TRANSIT',
    correlationId: randomUUID(),
  });
  const input = (): PublishOutboxEventInput => ({
    topic: 'shipment.status_changed',
    schemaVersion: 1,
    occurredAt: '2026-10-07T00:00:00Z',
    payload: payload(),
  });
  const query = jest.fn();
  const insert = jest.fn();
  const statuses = jest.fn();
  const tx = {
    $queryRaw: query,
    outboxEvent: { createMany: insert },
    standardShipmentStatus: { findMany: statuses },
  } as unknown as Prisma.TransactionClient;
  beforeEach(() => {
    jest.clearAllMocks();
    query.mockResolvedValue([
      { scope: 'PLATFORM', tenant: randomUUID(), warehouse: randomUUID() },
    ]);
    insert.mockResolvedValue({ count: 1 });
    statuses.mockResolvedValue([{ code: 'PICKED_UP' }, { code: 'IN_TRANSIT' }]);
  });
  it.each([
    { topic: 'carrier.status_update' },
    { schemaVersion: 2 },
    { occurredAt: '2026-02-31T00:00:00Z' },
    { eventId: 'not-a-uuid' },
  ])('rejects malformed contract before SQL: %j', async (change) => {
    await expect(
      publishOutboxEvent(tx, {
        ...input(),
        ...change,
      } as PublishOutboxEventInput),
    ).rejects.toBeDefined();
    expect(insert).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });
  it('rejects PII and SYSTEM/missing seller context without inserting', async () => {
    await expect(
      publishOutboxEvent(tx, {
        ...input(),
        payload: { ...payload(), recipientPhone: '0900000000' },
      } as PublishOutboxEventInput),
    ).rejects.toBeDefined();
    query.mockResolvedValue([
      { scope: 'SYSTEM', tenant: null, warehouse: randomUUID() },
    ]);
    await expect(publishOutboxEvent(tx, input())).rejects.toMatchObject({
      code: 'OUTBOX.INVALID_CONTEXT',
    });
    expect(insert).not.toHaveBeenCalled();
  });
  it('uses scoped tenant/warehouse and propagates insert failure to caller transaction', async () => {
    const tenant = randomUUID(),
      warehouse = randomUUID();
    query.mockResolvedValue([{ scope: 'PLATFORM', tenant, warehouse }]);
    const event = await publishOutboxEvent(tx, input());
    expect(event).toMatchObject({
      tenantId: tenant,
      warehouseId: warehouse,
      ownerScope: 'TENANT',
    });
    expect(insert.mock.calls[0]?.[0].data[0]).toMatchObject({
      tenantId: tenant,
      warehouseId: warehouse,
      aggregateType: 'shipment',
    });
    insert.mockRejectedValue(new Error('outbox-write-failed'));
    await expect(publishOutboxEvent(tx, input())).rejects.toThrow(
      'outbox-write-failed',
    );
  });
  it('rejects an unknown current or previous status without publishing', async () => {
    statuses.mockResolvedValue([{ code: 'PICKED_UP' }]);
    await expect(publishOutboxEvent(tx, input())).rejects.toMatchObject({
      code: 'OUTBOX.UNKNOWN_STATUS',
    });
    expect(insert).not.toHaveBeenCalled();
  });
});
