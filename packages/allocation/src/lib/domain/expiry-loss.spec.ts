import 'reflect-metadata';
import { expectedExpiryLoss } from './expiry-loss';

describe('expectedExpiryLoss', () => {
  it('reduces expected write-off when an order rescues an expiring lot', () => {
    const lot = {
      quantity: 20,
      allocated: 0,
      dailyVelocity: '0.5',
      remainingDays: 20,
      unitCostVnd: '9000',
    };

    expect(expectedExpiryLoss(lot)).toBe('90000');
    expect(expectedExpiryLoss({ ...lot, allocated: 10 })).toBe('0');
  });

  it('has zero loss when remaining sales capacity covers the stock', () => {
    expect(
      expectedExpiryLoss({
        quantity: 20,
        allocated: 0,
        dailyVelocity: '2',
        remainingDays: 20,
        unitCostVnd: '9000',
      }),
    ).toBe('0');
  });

  it('deducts only earlier fulfilled sales from later-lot capacity, including fractional demand', () => {
    expect(
      expectedExpiryLoss({
        quantity: 10,
        allocated: 0,
        dailyVelocity: '0.5',
        remainingDays: 21,
        priorSalesUnits: '0.5',
        unitCostVnd: '9000',
      }),
    ).toBe('0');
  });

  it('uses exact money above Number precision and rounds residual expected loss up to one VND', () => {
    expect(
      expectedExpiryLoss({
        quantity: 2,
        allocated: 0,
        dailyVelocity: '0.5',
        remainingDays: 1,
        unitCostVnd: '9007199254740993',
      }),
    ).toBe('13510798882111490');
  });

  it.each(['-1', 'NaN', 'Infinity'])(
    'rejects an invalid velocity %s',
    (dailyVelocity) => {
      expect(() =>
        expectedExpiryLoss({
          quantity: 20,
          allocated: 0,
          dailyVelocity,
          remainingDays: 20,
          unitCostVnd: '9000',
        }),
      ).toThrow();
    },
  );
});
