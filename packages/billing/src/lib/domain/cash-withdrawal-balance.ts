import { Prisma } from '@prisma/client';

export function cashWithdrawalBalance(
  operating: Prisma.Decimal,
  proceeds: Prisma.Decimal,
  reserved: Prisma.Decimal,
  disputed: Prisma.Decimal,
): { availableVnd: string; heldVnd: string } {
  return {
    availableVnd: Prisma.Decimal.max(
      0,
      Prisma.Decimal.min(operating, proceeds).minus(reserved).minus(disputed),
    ).toFixed(0),
    heldVnd: reserved.toFixed(0),
  };
}
