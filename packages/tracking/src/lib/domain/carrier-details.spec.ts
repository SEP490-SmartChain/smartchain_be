import { normalizeMockEvent, trackingEventDedupeKey } from './carrier-events';

const payload = {
  version: 2,
  eventId: 'test-event:1',
  carrierCode: 'GHN',
  packageRef: 'parcel',
  waybill: 'GHN-123',
  status: 'DELIVERY_FAILED',
  eventCode: 'DELIVERY_FAILED',
  occurredAt: '2026-11-21T00:00:00Z',
  reasonCode: 'CUSTOMER_UNREACHABLE',
  attempt: 2,
  weightGram: 1000,
  hub: { code: 'HN-1', name: 'Hub Hà Nội' },
  courier: {
    code: 'C-1',
    name: 'Shipper mô phỏng 01',
    phoneMasked: '09xx***123',
    vehiclePlate: '29X1-123.45',
  },
};
describe('Carrier callback v2 details', () => {
  it('retains only bounded normalized evidence and keeps the standard transition', () => {
    const event = normalizeMockEvent(payload);
    expect(event.mapping).toEqual({
      kind: 'STATUS',
      status: 'DELIVERY_FAILED',
    });
    expect(event.details).toEqual({
      reasonCode: payload.reasonCode,
      attempt: 2,
      weightGram: 1000,
      hub: payload.hub,
      courier: payload.courier,
    });
    expect(trackingEventDedupeKey(event)).toMatch(/^[a-f0-9]{64}$/);
  });
  it.each([
    'PICKUP_ASSIGNED',
    'AT_HUB',
    'OUT_FOR_DELIVERY',
    'REWEIGH',
    'ADDRESS_CHANGE',
  ])('records %s without adding a standard state', (eventCode) => {
    expect(
      normalizeMockEvent({ ...payload, eventCode, status: 'IN_TRANSIT' }),
    ).toMatchObject({
      rawCode: eventCode,
      mapping: { kind: 'STATUS', status: 'IN_TRANSIT' },
    });
  });
  it.each(['LOST', 'DAMAGED'])(
    'keeps %s as an exception rather than guessing a terminal state',
    (eventCode) => {
      expect(
        normalizeMockEvent({ ...payload, eventCode, status: 'IN_TRANSIT' })
          .mapping,
      ).toEqual({ kind: 'UNMAPPED' });
    },
  );
  it('rejects an unmasked phone and extra private courier fields', () => {
    expect(() =>
      normalizeMockEvent({
        ...payload,
        courier: { ...payload.courier, phoneMasked: '0901234567' },
      }),
    ).toThrow('masked');
    expect(() =>
      normalizeMockEvent({
        ...payload,
        courier: { ...payload.courier, phone: '0901234567' },
      }),
    ).toThrow('details');
  });
  it.each([
    { attempt: 0 },
    { weightGram: 2000001 },
    { reasonCode: 'x'.repeat(65) },
    { proof: { photoUrl: 'javascript:alert(1)' } },
    { privatePhone: 'secret' },
  ])('rejects invalid detail %j', (extra) => {
    expect(() => normalizeMockEvent({ ...payload, ...extra })).toThrow();
  });
  it('retains callback v1 compatibility', () => {
    expect(
      normalizeMockEvent({
        version: 1,
        eventId: 'legacy',
        carrierCode: 'GHN',
        packageRef: 'parcel',
        waybill: 'GHN-123',
        status: 'DELIVERED',
        occurredAt: payload.occurredAt,
      }),
    ).toMatchObject({
      rawCode: 'DELIVERED',
      mapping: { kind: 'STATUS', status: 'DELIVERED' },
    });
  });
});
