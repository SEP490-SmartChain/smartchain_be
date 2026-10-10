import { generateBinCodes } from './warehouse-layout.types';
const range = {
  aisleStart: 1,
  aisleCount: 1,
  rackStart: 1,
  rackCount: 1,
  levelStart: 1,
  levelCount: 1,
};
it('FE-18.01 UTC0010: Frozen range spans two aisles, two racks and two levels.', async () => {
  const input = Object.freeze({
    ...range,
    aisleCount: 2,
    rackCount: 2,
    levelCount: 2,
  });
  expect(generateBinCodes('WH', 'Z', input)).toEqual([
    'WH-Z-01-01-01',
    'WH-Z-01-01-02',
    'WH-Z-01-02-01',
    'WH-Z-01-02-02',
    'WH-Z-02-01-01',
    'WH-Z-02-01-02',
    'WH-Z-02-02-01',
    'WH-Z-02-02-02',
  ]);
  expect(input.aisleCount).toBe(2);
});
it('FE-18.01 UTC0011: Each range axis is tested with a nonfinite start (NaN or Infinity).', async () => {
  for (const field of ['aisleStart', 'rackStart', 'levelStart'])
    for (const value of [NaN, Infinity])
      expect(generateBinCodes('WH', 'Z', { ...range, [field]: value })).toEqual(
        [],
      );
});
it('FE-18.01 UTC0012: Aisle/rack ranges each exceed coordinate 99, or a count is zero.', async () => {
  for (const change of [
    { aisleStart: 99, aisleCount: 2 },
    { rackStart: 99, rackCount: 2 },
    { levelCount: 0 },
  ])
    expect(generateBinCodes('WH', 'Z', { ...range, ...change })).toEqual([]);
});
