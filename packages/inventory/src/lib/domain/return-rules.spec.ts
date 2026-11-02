import 'reflect-metadata';
import { assertReturnQuantity, assertReturnWindow } from './return-rules';
describe('return eligibility rules', () => {
  const delivered = new Date('2026-10-01T10:00:00Z');
  it('accepts a partial return exactly at the seven day boundary', () => {
    expect(() =>
      assertReturnWindow(delivered, new Date('2026-10-08T10:00:00Z')),
    ).not.toThrow();
    expect(() => assertReturnQuantity(2, 5, 3)).not.toThrow();
  });
  it.each([null, new Date('2026-10-09T00:00:00Z')])(
    'rejects missing or future delivery',
    (date) => {
      expect(() =>
        assertReturnWindow(date, new Date('2026-10-08T10:00:00Z')),
      ).toThrow(
        expect.objectContaining({ code: 'INVENTORY.RETURN_WINDOW_CLOSED' }),
      );
    },
  );
  it('rejects one millisecond outside the return window', () => {
    expect(() =>
      assertReturnWindow(delivered, new Date('2026-10-08T10:00:00.001Z')),
    ).toThrow(
      expect.objectContaining({ code: 'INVENTORY.RETURN_WINDOW_CLOSED' }),
    );
  });
  it.each([0, -1, 1.5, 3])(
    'rejects an invalid or cumulatively excessive quantity',
    (qty) => {
      expect(() => assertReturnQuantity(qty, 5, 3)).toThrow(
        expect.objectContaining({ code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED' }),
      );
    },
  );
});
