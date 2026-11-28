import {
  canBookAutoCodParcel,
  carrierOptionKey,
  stableAutoCodQuote,
} from './auto-cod-quote';
import type { DispatchCandidate } from './dispatch-snapshot';

function candidate(
  carrierCode: 'GHN' | 'GHTK',
  purchaseVnd: string,
): DispatchCandidate {
  return {
    carrierCode,
    purchaseVnd,
    accountId: `${carrierCode}-account`,
    carrierId: `${carrierCode}-carrier`,
    serviceId: `${carrierCode}-service`,
    serviceCode: carrierCode === 'GHN' ? '2' : 'road',
    rateCardId: null,
    rateCardVersion: null,
    chargeableWeightG: 500,
  };
}

describe('stableAutoCodQuote', () => {
  it('gates actual measurements against the selected booking service', () => {
    const large = { weightG: 20_000, lengthCm: 10, widthCm: 10, heightCm: 10 };
    const ghn = candidate('GHN', '12000');
    expect(canBookAutoCodParcel(ghn, large)).toBe(false);
    expect(canBookAutoCodParcel({ ...ghn, serviceCode: '5' }, large)).toBe(
      true,
    );
    const fractional = { ...large, weightG: 500, lengthCm: 10.5 };
    expect(canBookAutoCodParcel(ghn, fractional)).toBe(false);
    expect(canBookAutoCodParcel(candidate('GHTK', '12000'), fractional)).toBe(
      true,
    );
  });
  it.each([
    ['120000', '20000', '140000'],
    ['80000', '12000', '92000'],
    ['0', '12000', '12000'],
    ['0', '0', '0'],
  ])(
    'rechecks %s goods plus %s fee on final COD %s',
    async (goodsDueVnd, quotedFeeVnd, finalCodVnd) => {
      const price = jest.fn().mockResolvedValue({
        candidates: [candidate('GHN', quotedFeeVnd)],
        ruleId: null,
        ruleVersion: null,
      });
      await expect(
        stableAutoCodQuote(goodsDueVnd, '100000', new Set(), price),
      ).resolves.toMatchObject({ finalCodVnd });
      expect(price.mock.calls).toEqual([[goodsDueVnd], [finalCodVnd]]);
    },
  );

  it('rechecks the new carrier when final COD changes the routing rule', async () => {
    const price = jest.fn(async (cod: string) =>
      Number(cod) < 130000
        ? {
            candidates: [candidate('GHTK', '20000')],
            ruleId: 'economy',
            ruleVersion: 1,
          }
        : {
            candidates: [candidate('GHN', '30000')],
            ruleId: 'high-cod',
            ruleVersion: 3,
          },
    );
    await expect(
      stableAutoCodQuote('120000', '200000', new Set(), price),
    ).resolves.toMatchObject({
      candidate: { carrierCode: 'GHN', purchaseVnd: '30000' },
      finalCodVnd: '150000',
      priced: { ruleVersion: 3 },
    });
    expect(price.mock.calls).toEqual([['120000'], ['140000'], ['150000']]);
  });

  it('skips a rejected carrier and requotes the fallback at its own final COD', async () => {
    const old = candidate('GHTK', '20000');
    const fallback = candidate('GHN', '28000');
    const price = jest.fn().mockResolvedValue({
      candidates: [old, fallback],
      ruleId: null,
      ruleVersion: null,
    });
    const rejected = new Set([
      carrierOptionKey({
        carrierAccountId: old.accountId,
        serviceId: old.serviceId,
      }),
    ]);
    await expect(
      stableAutoCodQuote('120000', '200000', rejected, price),
    ).resolves.toMatchObject({
      candidate: fallback,
      finalCodVnd: '148000',
    });
    expect(price.mock.calls).toEqual([['120000'], ['148000']]);
  });

  it('does not settle on a COD-dependent price cycle', async () => {
    const price = jest.fn(async (cod: string) => ({
      candidates: [candidate('GHN', cod === '140000' ? '10000' : '20000')],
      ruleId: null,
      ruleVersion: null,
    }));
    await expect(
      stableAutoCodQuote('120000', '200000', new Set(), price),
    ).rejects.toMatchObject({ code: 'DISPATCH.AUTO_COD_QUOTE_UNSTABLE' });
    expect(price.mock.calls).toEqual([
      ['120000'],
      ['140000'],
      ['130000'],
      ['140000'],
    ]);
  });

  it('skips GHTK if the buyer COD plus declared value exceeds its service ceiling', async () => {
    const tooLarge = candidate('GHTK', '20000');
    const eligible = candidate('GHN', '22000');
    const price = jest.fn().mockResolvedValue({
      candidates: [tooLarge, eligible],
      ruleId: null,
      ruleVersion: null,
    });
    await expect(
      stableAutoCodQuote('19850000', '130000', new Set(), price),
    ).resolves.toMatchObject({ candidate: eligible, finalCodVnd: '19872000' });
    expect(price.mock.calls).toEqual([['19850000'], ['19872000']]);
  });
});
