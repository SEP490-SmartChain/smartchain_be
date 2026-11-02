import { isReturnNoticeEventV1 } from './return-notice-events';
const id = '10280000-0000-4000-8000-000000000001';
const event = {
  eventId: id,
  eventType: 'recall.customer_notification',
  schemaVersion: 1,
  occurredAt: '2026-11-01T00:00:00Z',
  recordedAt: '2026-11-01T00:00:00Z',
  tenantId: id,
  warehouseId: id,
  ownerScope: 'TENANT',
  payload: { lotId: id, parcelId: id, orderId: id, qty: 1 },
};
it('validates a closed seller-channel notice without customer contact data', () =>
  expect(isReturnNoticeEventV1(event)).toBe(true));
it.each([
  { ...event, payload: { ...event.payload, phone: 'private' } },
  { ...event, payload: { ...event.payload, qty: -1 } },
  { ...event, warehouseId: 'foreign' },
  { ...event, eventType: 'return.reverse_requested' },
])('rejects excess fields or invalid scope/data %#', (value) =>
  expect(isReturnNoticeEventV1(value)).toBe(false),
);
