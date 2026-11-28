import { orderIntakeError } from './order-intake.errors';
import type { OrderIntakeInput } from './order-intake.types';
import { paymentIssue } from './order-import-issues';

/** Merchandise COD excludes buyer freight (BR-16/54). Check both exact totals before accepting or previewing. */
export function validateOrderMoney(input: OrderIntakeInput): void {
  const policy = input.excelShipPolicy;
  if (policy) {
    const expectedFee =
      policy.mode === 'CUSTOMER_FIXED' ? policy.agreedFeeVnd : '0';
    if (
      input.collectionAmount !== undefined ||
      !input.paymentBreakdown ||
      input.shippingFeePayer !==
        (policy.mode === 'SHOP_PAYS' ? 'SENDER' : 'RECIPIENT') ||
      input.customerShippingFee !== expectedFee ||
      input.paymentBreakdown.shippingChargeAmount !== expectedFee ||
      input.paymentBreakdown.shippingPaidAmount !== '0'
    )
      throw orderIntakeError(
        'ORDERS.INVALID_PAYMENT_BREAKDOWN',
        'VALIDATION',
        'The Excel shipping policy must match the detailed payment amounts.',
      );
  }
  if (input.collectionAmount !== undefined) {
    if (
      !/^(0|[1-9]\d{0,11})$/.test(input.collectionAmount) ||
      input.paymentBreakdown !== undefined ||
      input.codAmount !== undefined ||
      input.customerShippingFee !== undefined ||
      input.shippingFeePayer !== undefined ||
      input.items.some((item) => item.unitPrice !== undefined)
    ) {
      throw orderIntakeError(
        'ORDERS.INVALID_PAYMENT_BREAKDOWN',
        'VALIDATION',
        'Supply one total collection amount; do not combine direct collection with payment breakdown or sale prices.',
      );
    }
    return;
  }
  if (input.items.some((item) => !/^(0|[1-9]\d{0,11})$/.test(item.unitPrice))) {
    throw orderIntakeError(
      'ORDERS.INVALID_PAYMENT_BREAKDOWN',
      'VALIDATION',
      'Legacy payment entry requires item sale prices.',
    );
  }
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
        {
          field: issue.field,
          reason: issue.reason,
          ...(issue.amount === undefined ? {} : { amount: issue.amount }),
          ...(issue.maximum === undefined ? {} : { maximum: issue.maximum }),
        },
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
