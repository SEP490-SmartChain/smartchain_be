import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { cartonPayload } from './receipt-cartons';

describe('SS-1073 physical carton command', () => {
  const asn = randomUUID(),
    input = {
      operationKey: randomUUID(),
      expectedVersion: 4,
      actualCartonCount: 3,
      reason: '  Counted physical cartons  ',
    };
  it('normalizes evidence and keeps a stable payload across version-only replay', () => {
    expect(cartonPayload(asn, input)).toEqual(
      cartonPayload(asn, { ...input, expectedVersion: 1 }),
    );
    expect(cartonPayload(asn, input).reason).toBe('Counted physical cartons');
    expect(cartonPayload(asn, input).hash).not.toBe(
      cartonPayload(asn, { ...input, actualCartonCount: 4 }).hash,
    );
    expect(cartonPayload(asn, input).hash).not.toBe(
      cartonPayload(randomUUID(), input).hash,
    );
  });
  it.each([-1, 0.5, NaN, Infinity, 1000001])(
    'rejects invalid physical counts %s',
    (actualCartonCount) => {
      expect(() => cartonPayload(asn, { ...input, actualCartonCount })).toThrow(
        expect.objectContaining({ code: 'INBOUND.CARTONS_INVALID' }),
      );
    },
  );
  it.each([0, 1000000])(
    'allows exact carton bounds %s for database evidence validation',
    (actualCartonCount) => {
      expect(() =>
        cartonPayload(asn, { ...input, actualCartonCount }),
      ).not.toThrow();
    },
  );
  it.each(['', '   ', 'a', 'x'.repeat(1001), 'bad\u0000note', 'bad\u007fnote'])(
    'rejects missing or unsafe confirmation notes',
    (reason) => {
      expect(() => cartonPayload(asn, { ...input, reason })).toThrow(
        expect.objectContaining({ code: 'INBOUND.CARTONS_INVALID' }),
      );
    },
  );
});
