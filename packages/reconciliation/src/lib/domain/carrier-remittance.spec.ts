import 'reflect-metadata';

import {
  compareCarrierSettlement,
  normalizeCarrierRemittance,
  type CarrierRemittanceInput,
} from './carrier-remittance';

describe('carrier remittance normalization (SS-1316)', () => {
  const net: CarrierRemittanceInput = {
    basis: 'NET_OF_FREIGHT',
    remittedCodVnd: '80000',
    withheldPurchaseFreightVnd: '20000',
    collectedCodVnd: '100000',
  };

  it('recovers gross COD once from a net bank remittance without using seller freight', () => {
    const result = normalizeCarrierRemittance(net);
    expect(result).toEqual({
      basis: 'NET_OF_FREIGHT',
      grossCodVnd: '100000',
      netRemittedVnd: '80000',
      withheldPurchaseFreightVnd: '20000',
      collectedEvidenceMatches: true,
    });
    // Seller freight of 25,000 was already debited: credit gross 100,000, leaving 75,000.
    expect(BigInt(result.grossCodVnd) - 25000n).toBe(75000n);
  });

  it('keeps gross remittance unchanged when carrier freight is billed separately', () => {
    expect(
      normalizeCarrierRemittance({
        basis: 'GROSS',
        remittedCodVnd: '100000',
        withheldPurchaseFreightVnd: '0',
      }).grossCodVnd,
    ).toBe('100000');
  });

  it('preserves exact amounts above Number.MAX_SAFE_INTEGER and handles zero COD', () => {
    expect(
      normalizeCarrierRemittance({
        basis: 'NET_OF_FREIGHT',
        remittedCodVnd: '9007199254740993',
        withheldPurchaseFreightVnd: '1',
      }).grossCodVnd,
    ).toBe('9007199254740994');
    expect(
      normalizeCarrierRemittance({
        basis: 'GROSS',
        remittedCodVnd: '0',
        withheldPurchaseFreightVnd: '0',
      }).grossCodVnd,
    ).toBe('0');
  });

  it.each(['-1', '01', '1.5', '1e3', '', '100000000000000000000'])(
    'rejects malformed or out-of-range VND: %s',
    (value) => {
      expect(() =>
        normalizeCarrierRemittance({ ...net, remittedCodVnd: value }),
      ).toThrow(
        expect.objectContaining({ code: 'RECONCILIATION.INVALID_REMITTANCE' }),
      );
    },
  );

  it('rejects a contradictory gross basis and overflow during gross-up', () => {
    expect(() =>
      normalizeCarrierRemittance({ ...net, basis: 'GROSS' }),
    ).toThrow(
      expect.objectContaining({ code: 'RECONCILIATION.INVALID_REMITTANCE' }),
    );
    expect(() =>
      normalizeCarrierRemittance({
        ...net,
        remittedCodVnd: '99999999999999999999',
      }),
    ).toThrow(
      expect.objectContaining({ code: 'RECONCILIATION.INVALID_REMITTANCE' }),
    );
  });

  it('retains an inconsistent independent collection amount as a discrepancy instead of silently rewriting it', () => {
    expect(
      normalizeCarrierRemittance({ ...net, collectedCodVnd: '99000' })
        .collectedEvidenceMatches,
    ).toBe(false);
    expect(
      normalizeCarrierRemittance({ ...net, collectedCodVnd: undefined })
        .collectedEvidenceMatches,
    ).toBeNull();
  });

  it('compares frozen purchase freight and exact COD at the tolerance boundary', () => {
    const input = {
      remittance: net,
      expectedCodVnd: '100000',
      expectedPurchaseFreightVnd: '20000',
      actualPurchaseFreightVnd: '20499',
      freightToleranceVnd: '500',
    };
    expect(compareCarrierSettlement(input).discrepancies).toEqual([]);
    expect(
      compareCarrierSettlement({ ...input, actualPurchaseFreightVnd: '20500' })
        .discrepancies,
    ).toEqual(['FREIGHT_MISMATCH']);
    expect(
      compareCarrierSettlement({ ...input, expectedCodVnd: '100001' })
        .grossCodDifferenceVnd,
    ).toBe('-1');
    expect(
      compareCarrierSettlement({ ...input, actualPurchaseFreightVnd: '19500' })
        .purchaseFreightDifferenceVnd,
    ).toBe('-500');
    expect(
      compareCarrierSettlement({
        ...input,
        remittance: { ...net, collectedCodVnd: '99000' },
      }).discrepancies,
    ).toEqual(['COLLECTION_REMITTANCE_MISMATCH']);
  });
});
