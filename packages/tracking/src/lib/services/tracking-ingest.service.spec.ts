import 'reflect-metadata';

import {
  buildShipmentEvents,
  TrackingIngestService,
} from './tracking-ingest.service';

const shipment = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '22222222-2222-4222-8222-222222222222',
  warehouseId: '33333333-3333-4333-8333-333333333333',
  fulfillmentOrderId: '44444444-4444-4444-8444-444444444444',
  orderId: '55555555-5555-4555-8555-555555555555',
};
const base = {
  receiptId: '66666666-6666-4666-8666-666666666666',
  carrierCode: 'GHTK',
  externalEventId: 'a'.repeat(64),
  eventTime: new Date('2026-11-10T01:00:00.000Z'),
  shipment,
  reason: null,
};

describe('buildShipmentEvents', () => {
  it('emits one status_changed event for ordinary transitions', () => {
    const events = buildShipmentEvents({
      ...base,
      from: 'IN_TRANSIT',
      to: 'DELIVERED',
    });
    expect(events.map((e) => e.eventType)).toEqual(['shipment.status_changed']);
    expect(events[0]).toMatchObject({
      tenantId: shipment.tenantId,
      warehouseId: shipment.warehouseId,
      payload: {
        previousStatus: 'IN_TRANSIT',
        status: 'DELIVERED',
        shipmentId: shipment.id,
      },
    });
  });

  it('adds shipment.returned exactly when entering the return flow', () => {
    const topics = (
      from: 'DELIVERY_FAILED' | 'RETURNING',
      to: 'RETURNING' | 'RETURNED',
    ) => buildShipmentEvents({ ...base, from, to }).map((e) => e.eventType);
    expect(topics('DELIVERY_FAILED', 'RETURNING')).toEqual([
      'shipment.status_changed',
      'shipment.returned',
    ]);
    expect(topics('RETURNING', 'RETURNED')).toEqual([
      'shipment.status_changed',
    ]);
    expect(topics('DELIVERY_FAILED', 'RETURNED')).toEqual([
      'shipment.status_changed',
      'shipment.returned',
    ]);
  });
});

describe('TrackingIngestService', () => {
  interface Call {
    action: string;
    options?: { jobId?: string };
  }

  function setup(
    handlers: Record<string, unknown[]>,
    parcelStatus: string | null = 'LABEL_CREATED',
  ) {
    const calls: Call[] = [];
    const update = jest.fn().mockResolvedValue({});
    const upsert = jest.fn().mockResolvedValue({});
    const findFirst = jest
      .fn()
      .mockResolvedValue(parcelStatus ? { status: parcelStatus } : null);
    const prisma = {
      withSystemJobContext: jest.fn(
        (
          _job: string,
          action: string,
          fn: (tx: unknown) => Promise<unknown>,
          options?: { jobId?: string },
        ) => {
          calls.push({ action, options });
          const tx = {
            $queryRaw: jest
              .fn()
              .mockResolvedValue(handlers[action]?.shift() ?? []),
            carrierWebhookReceipt: { update },
            fulfillmentOrder: { findFirst },
            operationalException: { upsert },
          };
          return fn(tx);
        },
      ),
    };
    return {
      service: new TrackingIngestService(prisma as never),
      calls,
      update,
      upsert,
    };
  }

  const receipt = {
    id: base.receiptId,
    carrier_code: 'GHTK',
    raw_code: '5',
    event_time: base.eventTime,
    mapping_kind: 'STATUS',
    mapped_status: 'DELIVERED',
    dedupe_key: 'a'.repeat(64),
    attempts: 0,
  };
  const row = {
    shipment_id: shipment.id,
    status: 'IN_TRANSIT',
    last_event_at: new Date('2026-11-09T00:00:00Z'),
    tenant_id: shipment.tenantId,
    warehouse_id: shipment.warehouseId,
    fulfillment_order_id: shipment.fulfillmentOrderId,
    order_id: shipment.orderId,
  };
  const claimed = (extra: Record<string, unknown> = {}) => ({
    'carrier_webhook.read': [[{ id: receipt.id }]],
    'carrier_webhook.update': [[{ ...receipt, ...extra }]],
  });

  it('is idle without receipts', async () => {
    const { service } = setup({ 'carrier_webhook.read': [[]] });
    await expect(service.processOne()).resolves.toBe('IDLE');
  });

  it('applies a valid transition and closes the receipt', async () => {
    const { service, update, calls } = setup({
      ...claimed(),
      'shipment.read': [[row]],
      'shipment.update': [[{ result: 'APPLIED' }]],
    });
    await expect(service.processOne()).resolves.toBe('APPLIED');
    expect(update).toHaveBeenCalledWith({
      where: { id: receipt.id },
      data: expect.objectContaining({ status: 'PROCESSED', result: 'APPLIED' }),
    });
    expect(
      calls
        .filter((c) => c.action !== 'carrier_webhook.read')
        .every((c) => c.options?.jobId === receipt.id),
    ).toBe(true);
  });

  it('raises a handover exception when the carrier picks up before the warehouse signs', async () => {
    const { service, upsert } = setup(
      {
        ...claimed({ mapped_status: 'PICKED_UP' }),
        'shipment.read': [[{ ...row, status: 'LABEL_CREATED' }]],
        'shipment.update': [[{ result: 'APPLIED' }]],
      },
      'LABEL_CREATED',
    );
    await expect(service.processOne()).resolves.toBe('APPLIED');
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { sourceKey: `handover-mismatch:${shipment.id}` },
        create: expect.objectContaining({
          reasonCode: 'HANDOVER.CARRIER_PICKUP_BEFORE_CONFIRMATION',
          status: 'OPEN',
          tenantId: shipment.tenantId,
          warehouseId: shipment.warehouseId,
        }),
      }),
    );
  });

  it('does not raise a handover exception after the warehouse has handed over', async () => {
    const { service, upsert } = setup(
      {
        ...claimed({ mapped_status: 'PICKED_UP' }),
        'shipment.read': [[{ ...row, status: 'LABEL_CREATED' }]],
        'shipment.update': [[{ result: 'APPLIED' }]],
      },
      'HANDED_OVER',
    );
    await expect(service.processOne()).resolves.toBe('APPLIED');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('records stale events without regressing state', async () => {
    const { service, update } = setup({
      ...claimed({ event_time: new Date('2026-11-01T00:00:00Z') }),
      'shipment.read': [[row]],
      'shipment.update': [[{ result: 'RECORDED' }]],
    });
    await expect(service.processOne()).resolves.toBe('RECORDED');
    expect(update).toHaveBeenCalledWith({
      where: { id: receipt.id },
      data: expect.objectContaining({ result: 'STALE_EVENT' }),
    });
  });

  it('keeps unmapped statuses as evidence and flags them in the result', async () => {
    const { service, update } = setup({
      ...claimed({
        mapping_kind: 'UNMAPPED',
        mapped_status: null,
        raw_code: 'lost',
      }),
      'shipment.read': [[row]],
      'shipment.update': [[{ result: 'RECORDED' }]],
    });
    await expect(service.processOne()).resolves.toBe('RECORDED');
    expect(update).toHaveBeenCalledWith({
      where: { id: receipt.id },
      data: expect.objectContaining({ result: 'UNMAPPED_STATUS' }),
    });
  });

  it('defers when the shipment is unknown or not yet trackable', async () => {
    const missing = setup({ ...claimed(), 'shipment.read': [[]] });
    await expect(missing.service.processOne()).resolves.toBe('DEFERRED');
    expect(missing.update).toHaveBeenCalledWith({
      where: { id: receipt.id },
      data: expect.objectContaining({
        status: 'RECEIVED',
        lastError: 'TRACKING.SHIPMENT_NOT_FOUND',
      }),
    });
    const pending = setup({
      ...claimed(),
      'shipment.read': [[{ ...row, status: 'BOOKING_PENDING' }]],
    });
    await expect(pending.service.processOne()).resolves.toBe('DEFERRED');
  });

  it('marks the receipt FAILED once attempts are exhausted', async () => {
    const { service, update } = setup({
      ...claimed({ attempts: 7 }),
      'shipment.read': [[]],
    });
    await service.processOne();
    expect(update).toHaveBeenCalledWith({
      where: { id: receipt.id },
      data: expect.objectContaining({ status: 'FAILED' }),
    });
  });

  it('re-decides on CONFLICT and leaves the receipt open', async () => {
    const { service, update } = setup({
      ...claimed(),
      'shipment.read': [[row]],
      'shipment.update': [[{ result: 'CONFLICT' }]],
    });
    await expect(service.processOne()).resolves.toBe('CONFLICT');
    expect(update).toHaveBeenCalledWith({
      where: { id: receipt.id },
      data: { availableAt: expect.any(Date) },
    });
  });
});
