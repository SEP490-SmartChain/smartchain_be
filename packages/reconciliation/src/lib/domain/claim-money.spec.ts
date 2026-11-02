import 'reflect-metadata';
import { claimCompensation } from './claim-money';

describe('Claim compensation cap', () => {
  it('caps declared cost times units at the contracted maximum', () => {
    expect(claimCompensation('150000', 3, '200000')).toBe('200000');
    expect(claimCompensation('150000', 3, '900000')).toBe('450000');
  });
  it('preserves integer VND above Number safe precision', () => {
    expect(
      claimCompensation('9007199254740993', 3, '99999999999999999999'),
    ).toBe('27021597764222979');
  });
  it('does not invent a positive credit for a zero cap', () =>
    expect(claimCompensation('100000', 2, '0')).toBe('0'));
  it.each([
    ['-1', 1, '100'],
    ['1.5', 1, '100'],
    ['10', 0, '100'],
    ['10', 1.5, '100'],
    ['10', 1, '-1'],
    ['1e9', 1, '100'],
  ])('rejects invalid cost/quantity/cap', (cost, units, cap) => {
    expect(() =>
      claimCompensation(String(cost), Number(units), String(cap)),
    ).toThrow();
  });
});
