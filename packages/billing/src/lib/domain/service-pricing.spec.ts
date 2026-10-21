import {
  priceServiceQuantity,
  validateServiceLines,
  type ServicePriceLine,
} from './service-pricing';

const order: ServicePriceLine = {
  feeType: 'PICK_PACK_ORDER',
  unit: 'ORDER',
  lowerBound: '0',
  upperBound: null,
  unitPriceVnd: '8000',
  rounding: 'CEIL_VND',
};

describe('service pricing', () => {
  it('records included and chargeable quantities when an operation crosses the allowance', () => {
    expect(priceServiceQuantity('PICK_PACK_ORDER', '2', '1', [order])).toEqual({
      includedQty: '1',
      chargeableQty: '1',
      unitPriceVnd: '8000',
      amountVnd: '8000',
      appliedRate: order,
    });
  });
  it('returns zero amount when the entire operation is included', () => {
    expect(
      priceServiceQuantity('PICK_PACK_ORDER', '1', '1', [order]).amountVnd,
    ).toBe('0');
  });
  it('rounds fractional daily volume up to an exact VND without floating point', () => {
    const line: ServicePriceLine = {
      ...order,
      feeType: 'STORAGE_M3_DAY',
      unit: 'M3_DAY',
      unitPriceVnd: '10001',
    };
    expect(
      priceServiceQuantity('STORAGE_M3_DAY', '0.000001', '0', [line]).amountVnd,
    ).toBe('1');
  });
  it.each(['-1', '0', 'NaN', '1e3', '0.0000001', '100000000000000'])(
    'rejects invalid quantity %s',
    (qty) => {
      expect(() =>
        priceServiceQuantity('PICK_PACK_ORDER', qty, '0', [order]),
      ).toThrow(
        expect.objectContaining({ code: 'COMMERCIAL.INVALID_QUANTITY' }),
      );
    },
  );
  it('retains the fractional remainder of a maximum VND rate until rounding', () => {
    expect(
      priceServiceQuantity('STORAGE_M3_DAY', '0.999999', '0', [
        {
          ...order,
          feeType: 'STORAGE_M3_DAY',
          unit: 'M3_DAY',
          unitPriceVnd: '99999999999999999999',
        },
      ]).amountVnd,
    ).toBe('99999900000000000000');
  });
  it('rejects missing rates even when usage is included', () => {
    expect(() => priceServiceQuantity('PICK_PACK_ORDER', '1', '1', [])).toThrow(
      expect.objectContaining({ code: 'COMMERCIAL.TARIFF_RATE_UNAVAILABLE' }),
    );
  });
  it('selects the next tier at its inclusive lower boundary', () => {
    const lines = [
      { ...order, upperBound: '10' },
      { ...order, lowerBound: '10', unitPriceVnd: '7000' },
    ];
    validateServiceLines(lines);
    expect(
      priceServiceQuantity('PICK_PACK_ORDER', '10', '0', lines).amountVnd,
    ).toBe('70000');
  });
  it('copies the selected rate so later catalog changes cannot rewrite its pricing evidence', () => {
    const selected = { ...order, lowerBound: '10', unitPriceVnd: '7000' };
    const result = priceServiceQuantity('PICK_PACK_ORDER', '10', '0', [
      { ...order, upperBound: '10' },
      selected,
    ]);

    expect(result).toMatchObject({ appliedRate: selected });
    selected.unitPriceVnd = '1';
    expect(result).toMatchObject({
      amountVnd: '70000',
      appliedRate: { lowerBound: '10', unitPriceVnd: '7000' },
    });
  });
  it.each([
    [{ ...order, lowerBound: '1' }],
    [
      { ...order, upperBound: '10' },
      { ...order, lowerBound: '9' },
    ],
    [
      { ...order, upperBound: '10' },
      { ...order, lowerBound: '11' },
    ],
    [{ ...order, unit: 'CARTON' }],
  ])('rejects non-contiguous bands and incorrect units', (...lines) => {
    expect(() => validateServiceLines(lines)).toThrow();
  });
});
