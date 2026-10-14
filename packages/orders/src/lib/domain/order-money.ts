import { orderIntakeError } from './order-intake.errors';
import type { OrderIntakeInput } from './order-intake.types';
import { paymentIssue } from './order-import-issues';

/** Merchandise COD excludes buyer freight (BR-16/54). Check both exact totals before accepting or previewing. */
export function validateOrderMoney(input: OrderIntakeInput): void {
  const goods = input.items.reduce(
    (sum, item) => sum + BigInt(item.qty) * BigInt(item.unitPrice),
    0n,
  );
  const collection =
    BigInt(input.codAmount) +
    (input.shippingFeePayer === 'RECIPIENT'
      ? BigInt(input.customerShippingFee)
      : 0n);
  if (input.paymentBreakdown) {
    const p = input.paymentBreakdown;
    const discount = BigInt(p.discountAmount);
    const paid = BigInt(p.goodsPaidAmount);
    const shipping = BigInt(p.shippingChargeAmount);
    const shippingPaid = BigInt(p.shippingPaidAmount);
    const issue = paymentIssue(goods, p, input.shippingFeePayer);
    if (issue)
      throw orderIntakeError(
        'ORDERS.INVALID_PAYMENT_BREAKDOWN',
        'VALIDATION',
        'Payment amount exceeds the permitted amount.',
        { ...issue },
      );
    if (
      discount < 0n ||
      discount > goods ||
      paid < 0n ||
      paid > goods - discount ||
      shipping < 0n ||
      shippingPaid < 0n ||
      shippingPaid > shipping ||
      (input.shippingFeePayer === 'SENDER' &&
        (shipping !== 0n || shippingPaid !== 0n)) ||
      BigInt(input.codAmount) !== goods - discount - paid ||
      BigInt(input.customerShippingFee) !== shipping - shippingPaid
    ) {
      throw orderIntakeError(
        'ORDERS.INVALID_PAYMENT_BREAKDOWN',
        'VALIDATION',
        'Discount, paid amounts and outstanding collection are inconsistent.',
      );
    }
  }
  if (goods > 999999999999n || collection > 999999999999n) {
    throw orderIntakeError(
      'ORDERS.AMOUNT_OUT_OF_RANGE',
      'VALIDATION',
      'Merchandise or total recipient collection exceeds the supported VND range.',
    );
  }
}
