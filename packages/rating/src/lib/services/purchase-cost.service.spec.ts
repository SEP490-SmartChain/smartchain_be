import { PurchaseCostService } from './purchase-cost.service';

const policy = {
  version: 1,
  divisor: 6000,
  roundingGram: 500,
  returnFeeVnd: '0',
  declaredValuePpm: 0,
};
const band = (
  minWeightG: number,
  maxWeightG: number | null,
  includedWeightG: number,
  basePriceVnd: string,
  stepPriceVnd: string,
) => ({
  minWeightG,
  maxWeightG,
  includedWeightG,
  stepWeightG: 500,
  basePriceVnd,
  stepPriceVnd,
});

describe('PurchaseCostService', () => {
  const service = new PurchaseCostService();
  const card = {
    policy,
    bands: [
      band(0, 2000, 500, '32000', '5000'),
      band(2000, null, 2000, '45000', '3000'),
    ],
  };

  it('charges the included weight, then each started step', () => {
    expect(service.priceAt(card, 500)).toBe(32_000);
    expect(service.priceAt(card, 501)).toBe(37_000);
    expect(service.priceAt(card, 1000)).toBe(37_000);
    expect(service.priceAt(card, 1001)).toBe(42_000);
  });

  it('switches to the heavier band at its lower limit', () => {
    expect(service.priceAt(card, 2000)).toBe(45_000);
    expect(service.priceAt(card, 5000)).toBe(63_000);
  });

  it('returns null when no band covers the weight or the policy is invalid', () => {
    expect(
      service.priceAt({ policy, bands: [band(0, 1000, 500, '1', '1')] }, 3000),
    ).toBeNull();
    expect(service.priceAt({ policy: {}, bands: card.bands }, 500)).toBeNull();
  });
});
