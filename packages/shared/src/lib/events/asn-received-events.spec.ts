import { randomUUID } from 'node:crypto';
import {
  isAsnReceivedEventV1,
  isAsnReceivedPayloadV1,
  type AsnReceivedEventV1,
} from './asn-received-events';
import { isOutboundEventV1 } from './outbound-events';
function event(): AsnReceivedEventV1 {
  return {
    eventId: randomUUID(),
    eventType: 'asn.received',
    schemaVersion: 1,
    occurredAt: '2026-10-14T10:00:00.000Z',
    recordedAt: '2026-10-14T10:00:00.000Z',
    ownerScope: 'TENANT',
    tenantId: randomUUID(),
    warehouseId: randomUUID(),
    payload: {
      asnId: randomUUID(),
      asnCode: 'ASN-TEST',
      receiptId: randomUUID(),
      reviewId: randomUUID(),
      receiptVersion: 5,
      receivedQty: 5,
      acceptedQty: 3,
      quarantinedQty: 1,
      rejectedQty: 1,
    },
  };
}
describe('ASN received event contract', () => {
  it('accepts a closed balanced physical receipt summary and outbound topic', () => {
    const value = event();
    expect(isAsnReceivedEventV1(value)).toBe(true);
    expect(isOutboundEventV1(value)).toBe(true);
    expect(
      isAsnReceivedPayloadV1({
        ...value.payload,
        receivedQty: 0,
        acceptedQty: 0,
        quarantinedQty: 0,
        rejectedQty: 0,
      }),
    ).toBe(true);
  });
  it.each([
    ['unbalanced', { acceptedQty: 4 }],
    ['negative', { rejectedQty: -1 }],
    ['fractional', { receivedQty: 5.5 }],
    ['unsafe', { receivedQty: Number.MAX_SAFE_INTEGER + 1 }],
    ['revision', { receiptVersion: 0 }],
    ['private data', { recipient: 'private@example.test' }],
    ['unknown identity', { asnId: 'other' }],
  ])('rejects %s payloads before delivery', (_name, extra) => {
    expect(
      isAsnReceivedEventV1({
        ...event(),
        payload: { ...event().payload, ...extra },
      }),
    ).toBe(false);
  });
  it.each([
    { schemaVersion: 2 },
    { ownerScope: 'PLATFORM' },
    { eventType: 'receipt.reviewed' },
    { occurredAt: 'yesterday' },
    { secret: 'test-only' },
  ])('rejects invalid event ownership/version/metadata %j', (extra) => {
    expect(isAsnReceivedEventV1({ ...event(), ...extra })).toBe(false);
  });
});
