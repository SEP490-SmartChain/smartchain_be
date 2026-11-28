import type { OrderPaymentBreakdown } from './order-intake.types';

export interface OrderImportIssue {
  field: string;
  row?: number;
  column?: string;
  reason:
    | 'QUANTITY'
    | 'MISSING_PRICE'
    | 'MONEY'
    | 'MAX_AMOUNT'
    | 'FREE_SHIPPING'
    | 'INCONSISTENT'
    | 'INVALID';
  amount?: string;
  maximum?: string;
}

export function paymentIssue(
  goods: bigint,
  p: OrderPaymentBreakdown,
  payer: string,
): OrderImportIssue | null {
  const discount = BigInt(p.discountAmount);
  const paid = BigInt(p.goodsPaidAmount);
  const shipping = BigInt(p.shippingChargeAmount);
  const shippingPaid = BigInt(p.shippingPaidAmount);
  for (const [field, amount, maximum] of [
    ['discountAmount', discount, goods],
    ['goodsPaidAmount', paid, goods - discount],
    ['shippingPaidAmount', shippingPaid, shipping],
  ] as const) {
    if (amount > maximum)
      return {
        field,
        reason: 'MAX_AMOUNT',
        amount: amount.toString(),
        maximum: maximum.toString(),
      };
  }
  if (payer === 'SENDER' && (shipping !== 0n || shippingPaid !== 0n))
    return { field: 'shippingChargeAmount', reason: 'FREE_SHIPPING' };
  return null;
}

export function fieldIssue(field: string): OrderImportIssue {
  return {
    field,
    reason:
      field === 'qty'
        ? 'QUANTITY'
        : [
              'unitPrice',
              'codAmount',
              'collectionAmount',
              'declaredValue',
              'customerShippingFee',
            ].includes(field)
          ? 'MONEY'
          : field === 'paymentBreakdown'
            ? 'INCONSISTENT'
            : 'INVALID',
  };
}
