import { Prisma } from '@prisma/client';

import { cashWithdrawalBalance } from './cash-withdrawal-balance';

const money = (amount: number) => new Prisma.Decimal(amount);

describe('cash withdrawal balance', () => {
  it('caps withdrawals by eligible proceeds and reserves outstanding requests', () => {
    expect(
      cashWithdrawalBalance(money(1200), money(798), money(200), money(0)),
    ).toEqual({ availableVnd: '598', heldVnd: '200' });
  });

  it('deducts disputed funds and does not release funds when the operating balance is lower', () => {
    expect(
      cashWithdrawalBalance(money(500), money(798), money(200), money(100)),
    ).toEqual({ availableVnd: '200', heldVnd: '200' });
  });

  it('never reports a negative withdrawable balance or treats a fee payment as proceeds', () => {
    expect(
      cashWithdrawalBalance(money(3000), money(0), money(0), money(0)),
    ).toEqual({ availableVnd: '0', heldVnd: '0' });
    expect(
      cashWithdrawalBalance(money(-20), money(100), money(0), money(0)),
    ).toEqual({ availableVnd: '0', heldVnd: '0' });
  });
});
