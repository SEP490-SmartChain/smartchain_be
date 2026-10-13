import { planPutaway, type PutawayBinCandidate } from './putaway-plan';

const bin = (
  id: string,
  units: number,
  preference: PutawayBinCandidate['preference'] = 3,
): PutawayBinCandidate => ({
  binId: id,
  code: id,
  freeUnits: units,
  preference,
});

describe('planPutaway', () => {
  it('prefers an existing matching SKU/lot over empty storage', () => {
    expect(planPutaway(7, [bin('A', 9), bin('B', 7, 0)])).toEqual([
      { binId: 'B', qty: 7 },
    ]);
  });
  it('avoids a split when one compatible bin holds the whole quantity', () => {
    expect(planPutaway(7, [bin('A', 3, 0), bin('B', 7, 2)])).toEqual([
      { binId: 'B', qty: 7 },
    ]);
  });
  it('splits exactly at capacity only when required', () => {
    expect(planPutaway(7, [bin('C', 3), bin('A', 4, 0)])).toEqual([
      { binId: 'A', qty: 4 },
      { binId: 'C', qty: 3 },
    ]);
  });
  it('returns no partial plan when total eligible capacity is insufficient', () => {
    expect(planPutaway(8, [bin('A', 4), bin('B', 3)])).toBeNull();
  });
  it('uses deterministic code and ID ties without mutating candidates', () => {
    const candidates = Object.freeze([bin('Z', 1), bin('A', 2)]);
    expect(planPutaway(1, candidates)).toEqual([{ binId: 'A', qty: 1 }]);
    expect(candidates.map((b) => b.binId)).toEqual(['Z', 'A']);
  });
  it('excludes zero-capacity bins and handles an empty candidate set', () => {
    expect(planPutaway(1, [bin('A', 0)])).toBeNull();
    expect(planPutaway(1, [])).toBeNull();
  });
  it.each([0, -1, 1.5, NaN, Infinity, 2147483648])(
    'rejects invalid quantity %s',
    (qty) => expect(() => planPutaway(qty, [])).toThrow(RangeError),
  );
  it('rejects duplicate bins and invalid capacity instead of overplanning', () => {
    expect(() => planPutaway(2, [bin('A', 1), bin('A', 1)])).toThrow(
      RangeError,
    );
    expect(() => planPutaway(1, [bin('A', -1)])).toThrow(RangeError);
    expect(() => planPutaway(1, [bin('A', 1.1)])).toThrow(RangeError);
  });
  it('preserves the maximum database quantity without floating arithmetic', () => {
    expect(planPutaway(2147483647, [bin('A', 2147483647)])).toEqual([
      { binId: 'A', qty: 2147483647 },
    ]);
  });
});
