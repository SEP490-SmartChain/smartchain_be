import { createHash } from 'node:crypto';

import type { OrderIntakeInput } from './order-intake.types';

/** Fixed field ordering makes hashes independent of JSON object property ordering. */
export function hashOrderPayload(input: OrderIntakeInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        ...(input.collectionAmount !== undefined
          ? { collectionAmount: input.collectionAmount }
          : {}),
        ...(input.deliveryNote !== undefined
          ? { deliveryNote: input.deliveryNote }
          : {}),
        // ECONOMY is the effective default, so it hashes like an omitted tier and
        // keeps idempotent retries of pre-tier requests compatible.
        ...(input.deliveryTier !== undefined && input.deliveryTier !== 'ECONOMY'
          ? { deliveryTier: input.deliveryTier }
          : {}),
        ...(input.excelShipPolicy
          ? {
              excelShipPolicy: {
                mode: input.excelShipPolicy.mode,
                ...(input.excelShipPolicy.mode === 'CUSTOMER_FIXED'
                  ? { agreedFeeVnd: input.excelShipPolicy.agreedFeeVnd }
                  : {}),
              },
            }
          : {}),
        externalOrderCode: input.externalOrderCode,
        sourceChannel: input.sourceChannel,
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        recipientAddress: input.recipientAddress,
        toProvinceCode: input.toProvinceCode,
        toWardCode: input.toWardCode,
        codAmount: input.codAmount,
        declaredValue: input.declaredValue,
        customerShippingFee: input.customerShippingFee,
        shippingFeePayer: input.shippingFeePayer,
        ...(input.paymentBreakdown
          ? {
              paymentBreakdown: {
                discountAmount: input.paymentBreakdown.discountAmount,
                goodsPaidAmount: input.paymentBreakdown.goodsPaidAmount,
                shippingChargeAmount:
                  input.paymentBreakdown.shippingChargeAmount,
                shippingPaidAmount: input.paymentBreakdown.shippingPaidAmount,
              },
            }
          : {}),
        items: input.items.map(({ productId, qty, unitPrice }) => ({
          productId,
          qty,
          unitPrice,
        })),
      }),
    )
    .digest('hex');
}
