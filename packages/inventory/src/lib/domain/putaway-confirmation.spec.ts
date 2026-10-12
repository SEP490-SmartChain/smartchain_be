import 'reflect-metadata';
import { putawayCommand } from './putaway-confirmation';
const task = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002';
const input = {
  operationKey: '00000000-0000-4000-8000-000000000003',
  expectedVersion: 2,
  fromBinScan: 'RC-01',
  toBinScan: 'ST-01',
  skuScan: 'SKU-01',
  lotScan: 'LOT-01',
  qty: 7,
};
describe('SS-1078 scan operation identity', () => {
  it('uses a bounded task/actor operation key and stable fingerprint', () => {
    const first = putawayCommand(task, actor, input, 'CONFIRM');
    expect(first.key.length).toBeLessThanOrEqual(160);
    expect(putawayCommand(task, actor, { ...input }, 'CONFIRM')).toEqual(first);
  });
  it.each([
    'fromBinScan',
    'toBinScan',
    'skuScan',
    'lotScan',
    'qty',
    'expectedVersion',
  ] as const)('binds %s to the exact retry', (field) => {
    const changed = {
      ...input,
      [field]: typeof input[field] === 'number' ? 8 : 'OTHER',
    };
    expect(putawayCommand(task, actor, changed, 'CONFIRM').hash).not.toBe(
      putawayCommand(task, actor, input, 'CONFIRM').hash,
    );
  });
  it.each([0, -1, 1.5, 2147483647, NaN])('refuses unsafe quantity %s', (qty) =>
    expect(() =>
      putawayCommand(task, actor, { ...input, qty }, 'CONFIRM'),
    ).toThrow(),
  );
  it.each(['', ' RC-01', 'RC-01 ', 'x'.repeat(129)])(
    'refuses invalid scan %s',
    (fromBinScan) =>
      expect(() =>
        putawayCommand(task, actor, { ...input, fromBinScan }, 'CONFIRM'),
      ).toThrow(),
  );
  it('refuses forged task, actor and operation IDs', () => {
    for (const index of [0, 1, 2]) {
      const ids = [task, actor, input.operationKey];
      ids[index] = 'wrong';
      expect(() =>
        putawayCommand(
          ids[0] ?? '',
          ids[1] ?? '',
          { ...input, operationKey: ids[2] ?? '' },
          'CONFIRM',
        ),
      ).toThrow();
    }
  });
  it('refuses a mismatched command kind', () =>
    expect(() => putawayCommand(task, actor, input, 'ASSIGN')).toThrow());
  it('binds assignment target to the retry', () => {
    const a = {
      operationKey: input.operationKey,
      expectedVersion: 1,
      assigneeId: actor,
    };
    expect(
      putawayCommand(task, actor, { ...a, assigneeId: task }, 'ASSIGN').hash,
    ).not.toEqual(putawayCommand(task, actor, a, 'ASSIGN').hash);
  });
});
