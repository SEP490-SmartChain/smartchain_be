import 'reflect-metadata';
import { relocationCommand } from './bin-relocation';
const stock = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002';
const input = {
  operationKey: '00000000-0000-4000-8000-000000000003',
  expectedVersion: 2,
  toBinId: '00000000-0000-4000-8000-000000000004',
  fromBinScan: 'A-1',
  toBinScan: 'B-1',
  skuScan: 'SKU-1',
  lotScan: 'LOT-1',
  qty: 3,
  reason: 'Move to a suitable shelf',
};
describe('UC-44 durable physical relocation identity', () => {
  it('normalizes UUIDs and ignores object key order on an exact semantic retry', () => {
    const reordered = Object.fromEntries(
      Object.entries(input).reverse(),
    ) as typeof input;
    expect(relocationCommand(stock, actor, reordered)).toEqual(
      relocationCommand(stock, actor, input),
    );
    expect(
      relocationCommand(stock.toUpperCase(), actor.toUpperCase(), {
        ...input,
        toBinId: input.toBinId.toUpperCase(),
      }),
    ).toEqual(relocationCommand(stock, actor, input));
    expect(
      relocationCommand(stock, actor, input).key.length,
    ).toBeLessThanOrEqual(160);
  });
  it.each([
    'fromBinScan',
    'toBinScan',
    'skuScan',
    'lotScan',
    'qty',
    'expectedVersion',
    'reason',
    'toBinId',
  ] as const)('binds %s to the attempted movement', (field) => {
    const change =
      field === 'toBinId'
        ? stock
        : typeof input[field] === 'number'
          ? 4
          : 'OTHER';
    expect(
      relocationCommand(stock, actor, { ...input, [field]: change }).hash,
    ).not.toEqual(relocationCommand(stock, actor, input).hash);
  });
  it.each([0, -1, 1.5, 2147483647, NaN])(
    'refuses invalid whole quantity %s',
    (qty) =>
      expect(() =>
        relocationCommand(stock, actor, { ...input, qty }),
      ).toThrow(),
  );
  it.each(['', ' A-1', 'A-1 ', 'x'.repeat(129)])(
    'refuses unsafe scan %s',
    (fromBinScan) =>
      expect(() =>
        relocationCommand(stock, actor, { ...input, fromBinScan }),
      ).toThrow(),
  );
  it.each(['', 'ab', 'reason ', 'x'.repeat(501)])(
    'refuses an invalid physical reason',
    (reason) =>
      expect(() =>
        relocationCommand(stock, actor, { ...input, reason }),
      ).toThrow(),
  );
});
