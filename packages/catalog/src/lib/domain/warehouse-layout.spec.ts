import { generateBinCodes } from './warehouse-layout.types';

describe('storage bin code contract', () => {
  const range = {
    aisleStart: 3,
    aisleCount: 1,
    rackStart: 2,
    rackCount: 1,
    levelStart: 1,
    levelCount: 2,
  };
  it('uses the warehouse-zone-aisle-rack-level format deterministically', () => {
    expect(generateBinCodes('DN', 'A', range)).toEqual([
      'DN-A-03-02-01',
      'DN-A-03-02-02',
    ]);
  });
  it.each([
    { aisleStart: 0 },
    { levelStart: 99, levelCount: 2 },
    { rackCount: 1.5 },
    { aisleCount: 20, rackCount: 20 },
  ])('rejects invalid or unbounded ranges %j', (invalid) => {
    expect(generateBinCodes('DN', 'A', { ...range, ...invalid })).toEqual([]);
  });
  it('returns a single zero-padded code at the lower coordinate boundary [UTC-BIN-06]', () => {
    expect(
      generateBinCodes('DN', 'A', {
        aisleStart: 1,
        aisleCount: 1,
        rackStart: 1,
        rackCount: 1,
        levelStart: 1,
        levelCount: 1,
      }),
    ).toEqual(['DN-A-01-01-01']);
  });
  it('returns a code at the inclusive upper coordinate boundary [UTC-BIN-07]', () => {
    expect(
      generateBinCodes('DN', 'A', {
        aisleStart: 99,
        aisleCount: 1,
        rackStart: 99,
        rackCount: 1,
        levelStart: 99,
        levelCount: 1,
      }),
    ).toEqual(['DN-A-99-99-99']);
  });
  it('returns 200 unique codes at the bulk size boundary [UTC-BIN-08]', () => {
    const codes = generateBinCodes('DN', 'A', {
      aisleStart: 1,
      aisleCount: 10,
      rackStart: 1,
      rackCount: 10,
      levelStart: 1,
      levelCount: 2,
    });

    expect(codes).toHaveLength(200);
    expect(new Set(codes).size).toBe(200);
    expect(codes[0]).toBe('DN-A-01-01-01');
    expect(codes.at(-1)).toBe('DN-A-10-10-02');
  });
  it('returns no codes when a valid coordinate range would create 201 bins [UTC-BIN-09]', () => {
    expect(
      generateBinCodes('DN', 'A', {
        aisleStart: 1,
        aisleCount: 67,
        rackStart: 1,
        rackCount: 1,
        levelStart: 1,
        levelCount: 3,
      }),
    ).toEqual([]);
  });
});
