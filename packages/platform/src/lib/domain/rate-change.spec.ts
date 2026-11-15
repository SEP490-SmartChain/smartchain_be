import { detectPriceChanges, type ObservedPrice } from './rate-change';

const row = (
  scenarioId: string,
  priceVnd: number,
  carrierId = 'c1',
  serviceId = 's1',
): ObservedPrice => ({
  scenarioId,
  carrierId,
  serviceId,
  priceVnd,
});

describe('detectPriceChanges', () => {
  it('reports moves at or above the threshold, largest first', () => {
    const result = detectPriceChanges(
      [row('a', 30000), row('b', 30000), row('c', 30000)],
      [row('a', 30000), row('b', 33600), row('c', 21000)],
    );
    expect(
      result.map((change) => [change.scenarioId, change.deltaPct]),
    ).toEqual([
      ['c', -30],
      ['b', 12],
    ]);
  });

  it('ignores moves below the threshold', () => {
    expect(detectPriceChanges([row('a', 30000)], [row('a', 31400)])).toEqual(
      [],
    );
    expect(
      detectPriceChanges([row('a', 30000)], [row('a', 31500)], 5),
    ).toHaveLength(1);
  });

  it('skips scenarios that are new, re-served by another service, or have no usable baseline', () => {
    expect(
      detectPriceChanges(
        [row('a', 30000, 'c1', 's1')],
        [row('a', 99000, 'c1', 's2')],
      ),
    ).toEqual([]);
    expect(detectPriceChanges([], [row('a', 99000)])).toEqual([]);
    expect(detectPriceChanges([row('a', 0)], [row('a', 99000)])).toEqual([]);
  });

  it('rejects a non-positive threshold', () => {
    expect(() => detectPriceChanges([], [], 0)).toThrow(
      'RATE_CHANGE.INVALID_THRESHOLD',
    );
  });
});
