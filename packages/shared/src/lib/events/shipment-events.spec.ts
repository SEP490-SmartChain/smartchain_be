import { randomUUID } from 'node:crypto';
import {
  isShipmentEventV1,
  shouldPublishShipmentChange,
  validateShipmentEventPayload,
} from './shipment-events';

const payload = {
  shipmentId: randomUUID(),
  fulfillmentOrderId: randomUUID(),
  orderId: randomUUID(),
  carrierCode: 'GHN',
  externalEventId: 'carrier-123',
  eventTime: '2026-10-07T00:00:00Z',
  previousStatus: 'PICKED_UP',
  status: 'IN_TRANSIT',
  correlationId: randomUUID(),
};
describe('Shipment event contract v1', () => {
  it('accepts only the closed status payload and version 1', () => {
    expect(() =>
      validateShipmentEventPayload('shipment.status_changed', 1, payload),
    ).not.toThrow();
    for (const data of [
      { ...payload, apiToken: 'secret' },
      { ...payload, codAmount: 100 },
      { ...payload, eventTime: '2026-02-30T00:00:00Z' },
      { ...payload, status: payload.previousStatus },
      { ...payload, carrierCode: ' ' },
    ]) {
      expect(() =>
        validateShipmentEventPayload('shipment.status_changed', 1, data),
      ).toThrow();
    }
    expect(() =>
      validateShipmentEventPayload('shipment.status_changed', 2, payload),
    ).toThrow();
  });
  it('rejects return fields on a status event, including persisted envelopes', () => {
    const data = { ...payload, returnOrderId: randomUUID() };
    expect(() =>
      validateShipmentEventPayload('shipment.status_changed', 1, data),
    ).toThrow();
    expect(() =>
      validateShipmentEventPayload('shipment.returned', 1, data),
    ).not.toThrow();
    expect(
      isShipmentEventV1({
        eventId: randomUUID(),
        eventType: 'shipment.status_changed',
        schemaVersion: 1,
        ownerScope: 'TENANT',
        tenantId: randomUUID(),
        warehouseId: randomUUID(),
        occurredAt: payload.eventTime,
        recordedAt: payload.eventTime,
        payload: data,
      }),
    ).toBe(false);
  });
  it('suppresses duplicate, equal and older carrier timestamps', () => {
    expect(shouldPublishShipmentChange(null, payload.eventTime, false)).toBe(
      true,
    );
    expect(shouldPublishShipmentChange(null, payload.eventTime, true)).toBe(
      false,
    );
    expect(
      shouldPublishShipmentChange(payload.eventTime, payload.eventTime, false),
    ).toBe(false);
    expect(
      shouldPublishShipmentChange(
        '2026-10-08T00:00:00Z',
        payload.eventTime,
        false,
      ),
    ).toBe(false);
    expect(
      shouldPublishShipmentChange(
        '2026-10-06T00:00:00Z',
        payload.eventTime,
        false,
      ),
    ).toBe(true);
  });
});
