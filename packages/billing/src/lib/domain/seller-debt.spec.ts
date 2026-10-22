import { Prisma } from '@prisma/client';

import { sellerDebt } from './seller-debt';

const now = new Date('2026-11-09T00:00:00+07:00');
const limit = new Prisma.Decimal('5000000');
const row = (id: string, amount: string, at = '2026-11-01T00:00:00+07:00') => ({
  id,
  signedAmountVnd: new Prisma.Decimal(amount),
  postedAt: new Date(at),
});

describe('sellerDebt', () => {
  it('keeps the original age when a partial receipt leaves old debt outstanding', () => {
    expect(
      sellerDebt(
        [
          row('fee', '-5000000'),
          row('receipt', '1000000', '2026-11-08T12:00:00+07:00'),
        ],
        limit,
        now,
      ),
    ).toMatchObject({
      debtVnd: '4000000',
      oldestUnpaidAt: row('fee', '-1').postedAt.toISOString(),
      isOverdue: true,
      isBlocked: true,
    });
  });
  it('ages the remaining unpaid charge rather than a previously settled fee', () => {
    expect(
      sellerDebt(
        [
          row('old', '-1000'),
          row('paid', '1000', '2026-11-02T12:00:00+07:00'),
          row('new', '-2000', '2026-11-08T12:00:00+07:00'),
        ],
        limit,
        now,
      ),
    ).toMatchObject({ debtVnd: '2000', isOverdue: false, isBlocked: false });
  });
  it('uses prepaid operating credit before creating debt', () => {
    expect(
      sellerDebt(
        [
          row('credit', '6000000'),
          row('fee', '-5000000', '2026-11-02T00:00:00+07:00'),
        ],
        limit,
        now,
      ),
    ).toMatchObject({
      balanceVnd: '1000000',
      debtVnd: '0',
      oldestUnpaidAt: null,
      isBlocked: false,
    });
  });
  it.each([
    ['-5000000', false],
    ['-5000001', true],
  ])('blocks only debt above the credit limit: %s', (amount, expected) => {
    expect(
      sellerDebt([row('fee', amount, '2026-11-08T00:00:00+07:00')], limit, now)
        .isBlocked,
    ).toBe(expected);
  });
  it('does not block at exactly seven business dates but blocks on the eighth', () => {
    const rows = [row('fee', '-1000')];
    expect(
      sellerDebt(rows, limit, new Date('2026-11-08T23:59:59+07:00')).isOverdue,
    ).toBe(false);
    expect(sellerDebt(rows, limit, now).isOverdue).toBe(true);
  });
  it('unblocks immediately after full settlement and ignores future-dated postings', () => {
    expect(
      sellerDebt(
        [
          row('fee', '-9000000'),
          row('paid', '9000000', '2026-11-08T12:00:00+07:00'),
          row('future', '-10000000', '2026-12-01T00:00:00Z'),
        ],
        limit,
        now,
      ),
    ).toMatchObject({ debtVnd: '0', isBlocked: false });
  });
});
