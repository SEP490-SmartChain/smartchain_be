import { createHmac } from 'node:crypto';

import {
  CarrierEventInvalidError,
  normalizeCarrierEvent,
  normalizeGhnEvent,
  normalizeGhtkEvent,
  parseCarrierTime,
  trackingEventDedupeKey,
} from './carrier-events';
import {
  decideTransition,
  entersReturnFlow,
  isTerminalShipmentStatus,
} from './shipment-status';
import { verifyHmacSha256, verifySharedToken } from './webhook-auth';

const T0 = new Date('2026-11-10T01:00:00.000Z');
const T1 = new Date('2026-11-10T02:00:00.000Z');

describe('decideTransition', () => {
  it('applies a valid forward transition', () => {
    expect(
      decideTransition({
        current: 'PICKED_UP',
        next: 'IN_TRANSIT',
        eventTime: T1,
        lastEventAt: T0,
      }),
    ).toEqual({ apply: true });
  });

  it('rejects events older than the last applied one (BR-27)', () => {
    expect(
      decideTransition({
        current: 'DELIVERED',
        next: 'IN_TRANSIT',
        eventTime: T0,
        lastEventAt: T1,
      }),
    ).toEqual({ apply: false, reason: 'STALE_EVENT' });
  });

  it('never regresses from a terminal status even with a newer event', () => {
    expect(
      decideTransition({
        current: 'DELIVERED',
        next: 'IN_TRANSIT',
        eventTime: T1,
        lastEventAt: T0,
      }),
    ).toEqual({ apply: false, reason: 'INVALID_TRANSITION' });
  });

  it('ignores a repeated status and accepts the first event without lastEventAt', () => {
    expect(
      decideTransition({
        current: 'IN_TRANSIT',
        next: 'IN_TRANSIT',
        eventTime: T1,
        lastEventAt: T0,
      }),
    ).toEqual({ apply: false, reason: 'SAME_STATUS' });
    expect(
      decideTransition({
        current: 'LABEL_CREATED',
        next: 'PICKED_UP',
        eventTime: T0,
        lastEventAt: null,
      }),
    ).toEqual({ apply: true });
  });

  it('allows redelivery after a failed attempt and the return path', () => {
    for (const next of [
      'IN_TRANSIT',
      'DELIVERED',
      'RETURNING',
      'RETURNED',
    ] as const)
      expect(
        decideTransition({
          current: 'DELIVERY_FAILED',
          next,
          eventTime: T1,
          lastEventAt: T0,
        }).apply,
      ).toBe(true);
  });

  it.each([
    ['LABEL_CREATED', 'DELIVERED'],
    ['LABEL_CREATED', 'DELIVERY_FAILED'],
    ['PICKED_UP', 'RETURNING'],
    ['PICKED_UP', 'RETURNED'],
    ['IN_TRANSIT', 'RETURNING'],
    ['IN_TRANSIT', 'RETURNED'],
  ] as const)(
    'applies %s -> %s when the carrier skips intermediate statuses',
    (current, next) => {
      expect(
        decideTransition({ current, next, eventTime: T1, lastEventAt: T0 }),
      ).toEqual({ apply: true });
    },
  );

  it.each([
    ['LABEL_CREATED', 'RETURNING'],
    ['DELIVERED', 'RETURNING'],
    ['RETURNED', 'IN_TRANSIT'],
    ['CANCELLED', 'PICKED_UP'],
  ] as const)('still rejects %s -> %s', (current, next) => {
    expect(
      decideTransition({ current, next, eventTime: T1, lastEventAt: T0 }),
    ).toEqual({ apply: false, reason: 'INVALID_TRANSITION' });
  });

  it('marks terminal statuses', () => {
    expect(isTerminalShipmentStatus('DELIVERED')).toBe(true);
    expect(isTerminalShipmentStatus('RETURNED')).toBe(true);
    expect(isTerminalShipmentStatus('CANCELLED')).toBe(true);
    expect(isTerminalShipmentStatus('RETURNING')).toBe(false);
  });

  it('flags return flow entry once, including carriers that skip RETURNING', () => {
    expect(entersReturnFlow('DELIVERY_FAILED', 'RETURNING')).toBe(true);
    expect(entersReturnFlow('DELIVERY_FAILED', 'RETURNED')).toBe(true);
    expect(entersReturnFlow('RETURNING', 'RETURNED')).toBe(false);
    expect(entersReturnFlow('IN_TRANSIT', 'DELIVERED')).toBe(false);
  });
});

describe('GHN normalisation', () => {
  const base = {
    Type: 'switch_status',
    Status: 'delivered',
    OrderCode: 'LADFYR',
    ClientOrderCode: 'orca-1',
    Time: '2026-07-15T04:49:47.811Z',
    Reason: '',
  };

  it('maps switch_status events', () => {
    expect(normalizeGhnEvent(base)).toMatchObject({
      carrierCode: 'GHN',
      trackingNumber: 'LADFYR',
      clientReference: 'orca-1',
      rawCode: 'delivered',
      mapping: { kind: 'STATUS', status: 'DELIVERED' },
    });
  });

  it('skips non-status event types', () => {
    expect(normalizeGhnEvent({ ...base, Type: 'update_cod' })).toBeNull();
  });

  it('keeps lost/damage/exception/scrap and unknown codes UNMAPPED instead of guessing', () => {
    for (const Status of ['lost', 'damage', 'exception', 'scrap', 'brand_new'])
      expect(normalizeGhnEvent({ ...base, Status })?.mapping).toEqual({
        kind: 'UNMAPPED',
      });
  });

  it('rejects malformed payloads', () => {
    expect(() => normalizeGhnEvent({ ...base, OrderCode: '' })).toThrow(
      CarrierEventInvalidError,
    );
    expect(() => normalizeGhnEvent({ ...base, Time: 'yesterday' })).toThrow(
      CarrierEventInvalidError,
    );
    expect(() => normalizeGhnEvent([])).toThrow(CarrierEventInvalidError);
  });
});

describe('GHTK normalisation', () => {
  const base = {
    label_id: 'S1.A1.17373471',
    partner_id: 'orca-2',
    status_id: 5,
    action_time: '2026-07-15T11:49:47+07:00',
    reason: '',
  };

  it('maps official statuses including form-encoded string ids', () => {
    expect(normalizeGhtkEvent(base).mapping).toEqual({
      kind: 'STATUS',
      status: 'DELIVERED',
    });
    expect(normalizeGhtkEvent({ ...base, status_id: '-1' }).mapping).toEqual({
      kind: 'STATUS',
      status: 'CANCELLED',
    });
    expect(normalizeGhtkEvent({ ...base, status_id: '21' }).mapping).toEqual({
      kind: 'STATUS',
      status: 'RETURNED',
    });
  });

  it('treats shipper reports as informational and unknown ids as unmapped', () => {
    expect(normalizeGhtkEvent({ ...base, status_id: 123 }).mapping).toEqual({
      kind: 'INFORMATIONAL',
    });
    expect(normalizeGhtkEvent({ ...base, status_id: 13 }).mapping).toEqual({
      kind: 'UNMAPPED',
    });
    expect(normalizeGhtkEvent({ ...base, status_id: 9999 }).mapping).toEqual({
      kind: 'UNMAPPED',
    });
  });

  it('rejects bad status ids', () => {
    expect(() => normalizeGhtkEvent({ ...base, status_id: 'x' })).toThrow(
      CarrierEventInvalidError,
    );
    expect(() => normalizeGhtkEvent({ ...base, status_id: 1.5 })).toThrow(
      CarrierEventInvalidError,
    );
  });
});

describe('time parsing and dedupe', () => {
  it('treats zone-less carrier times as +07:00', () => {
    expect(parseCarrierTime('2026-07-15 11:49:47', 't').toISOString()).toBe(
      '2026-07-15T04:49:47.000Z',
    );
    expect(parseCarrierTime('2026-07-15T04:49:47Z', 't').toISOString()).toBe(
      '2026-07-15T04:49:47.000Z',
    );
  });

  it('produces the same key for the same event and differs per code', () => {
    const key = (statusId: number): string => {
      const event = normalizeCarrierEvent('GHTK', {
        label_id: 'X',
        status_id: statusId,
        action_time: '2026-07-15T04:49:47Z',
      });
      if (!event) throw new Error('expected a normalised event');
      return trackingEventDedupeKey(event);
    };
    expect(key(3)).toBe(key(3));
    expect(key(3)).not.toBe(key(4));
    expect(key(3)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects unsupported carriers', () => {
    expect(() => normalizeCarrierEvent('VTP', {})).toThrow(
      CarrierEventInvalidError,
    );
  });
});

describe('webhook authentication', () => {
  const body = Buffer.from('{"a":1}');
  const sig = `sha256=${createHmac('sha256', 'k').update(body).digest('hex')}`;

  it('verifies shared tokens only when both sides are present and equal', () => {
    expect(verifySharedToken('secret', 'secret')).toBe(true);
    expect(verifySharedToken('secret', 'secreT')).toBe(false);
    expect(verifySharedToken(undefined, 'x')).toBe(false);
    expect(verifySharedToken('x', undefined)).toBe(false);
    expect(verifySharedToken('', '')).toBe(false);
  });

  it('verifies HMAC over the raw bytes', () => {
    expect(verifyHmacSha256('k', body, sig)).toBe(true);
    expect(verifyHmacSha256('k', Buffer.from('{"a":2}'), sig)).toBe(false);
    expect(verifyHmacSha256('other', body, sig)).toBe(false);
    expect(verifyHmacSha256('k', body, 'sha256=zz')).toBe(false);
    expect(verifyHmacSha256('k', body, undefined)).toBe(false);
    expect(verifyHmacSha256('k', undefined, sig)).toBe(false);
  });
});
