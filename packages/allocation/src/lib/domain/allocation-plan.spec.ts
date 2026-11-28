import 'reflect-metadata';
import { allocationOptions, planWarehouses, splitCod } from './allocation-plan';

describe('allocationOptions', () => {
  it('includes split alternatives even when one warehouse can supply the whole order', () => {
    const demand = ['rice', 'tea'].map((id) => ({
      id,
      productId: id,
      qty: 1,
      unitValueVnd: '100000',
    }));
    const options = allocationOptions(demand, [
      { id: 'HN', rank: 0, stock: { rice: 1, tea: 1 } },
      { id: 'DN', rank: 1, stock: { rice: 1 } },
      { id: 'HCM', rank: 2, stock: { tea: 1 } },
    ]);

    expect(options).toContainEqual([
      {
        warehouseId: 'HN',
        lines: demand.map((d) => ({ itemId: d.id, productId: d.id, qty: 1 })),
      },
    ]);
    expect(options).toContainEqual([
      {
        warehouseId: 'DN',
        lines: [{ itemId: 'rice', productId: 'rice', qty: 1 }],
      },
      {
        warehouseId: 'HCM',
        lines: [{ itemId: 'tea', productId: 'tea', qty: 1 }],
      },
    ]);
  });
});

describe('planWarehouses', () => {
  const demand = [
    { id: 'rice', productId: 'rice', qty: 2, unitValueVnd: '100000' },
    { id: 'tea', productId: 'tea', qty: 1, unitValueVnd: '150000' },
  ];
  it('prefers a feasible single warehouse over a nearer partial warehouse', () => {
    expect(
      planWarehouses(demand, [
        { id: 'HN', rank: 0, stock: { rice: 2 } },
        { id: 'DN', rank: 1, stock: { rice: 2, tea: 1 } },
      ]),
    ).toMatchObject({ status: 'ALLOCATED', parcels: [{ warehouseId: 'DN' }] });
  });
  it('minimizes parcel count before ranking warehouses', () => {
    expect(
      planWarehouses(demand, [
        { id: 'HN', rank: 0, stock: { rice: 1 } },
        { id: 'HCM', rank: 1, stock: { rice: 1 } },
        { id: 'DN', rank: 2, stock: { rice: 2, tea: 1 } },
      ]),
    ).toMatchObject({ parcels: [{ warehouseId: 'DN' }] });
  });
  it('returns no partial reservations for insufficient network stock', () => {
    expect(
      planWarehouses(demand, [{ id: 'HN', rank: 0, stock: { rice: 2 } }]),
    ).toEqual({ status: 'BACKORDER', parcels: [] });
  });
  it('requires manual review when four warehouses are necessary', () => {
    const lines = ['a', 'b', 'c', 'd'].map((id) => ({
      id,
      productId: id,
      qty: 1,
      unitValueVnd: '1',
    }));
    expect(
      planWarehouses(
        lines,
        lines.map((d, rank) => ({ id: d.id, rank, stock: { [d.id]: 1 } })),
      ),
    ).toEqual({ status: 'MANUAL_REVIEW', parcels: [] });
  });
  it('splits only the missing quantities in stable warehouse order', () => {
    expect(
      planWarehouses(demand, [
        { id: 'HN', rank: 0, stock: { rice: 2 } },
        { id: 'DN', rank: 1, stock: { tea: 1 } },
      ]),
    ).toMatchObject({
      status: 'ALLOCATED',
      parcels: [
        { warehouseId: 'HN', lines: [{ productId: 'rice', qty: 2 }] },
        { warehouseId: 'DN', lines: [{ productId: 'tea', qty: 1 }] },
      ],
    });
  });
});
describe('splitCod', () => {
  it.each([
    ['200000', '0', ['120000', '80000']],
    ['220000', '20000', ['140000', '80000']],
  ])(
    'conserves Excel collection %s and assigns fixed freight %s once',
    (total, freight, expected) => {
      expect(splitCod(total, freight, ['120000', '80000'])).toEqual(expected);
    },
  );

  it('keeps later shares in thousand-VND units when rounding would exceed collectible COD', () => {
    const shares = splitCod('1600', '0', ['0', '1', '1']).map(BigInt);
    expect(shares.reduce((a, b) => a + b, 0n)).toBe(1600n);
    expect(shares.slice(1).every((v) => v % 1000n === 0n && v >= 0n)).toBe(
      true,
    );
  });
  it('assigns buyer freight to the first parcel', () =>
    expect(splitCod('380000', '30000', ['200000', '150000'])).toEqual([
      '230000',
      '150000',
    ]));
  it('preserves exact COD above Number precision', () => {
    const total = '9007199254740993';
    expect(
      splitCod(total, '30000', ['200000', '150000']).reduce(
        (sum, v) => sum + BigInt(v),
        0n,
      ),
    ).toBe(BigInt(total));
  });
  it('never produces negative shares for tiny collection amounts', () =>
    expect(splitCod('1100', '0', ['1', '1', '1'])).toEqual(['1100', '0', '0']));
  it('rejects fractional currency', () =>
    expect(() => splitCod('1.5', '0', ['1'])).toThrow());
  it('handles a prepaid order', () =>
    expect(splitCod('0', '0', ['100', '200'])).toEqual(['0', '0']));
});
