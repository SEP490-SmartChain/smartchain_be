import { createHash } from 'node:crypto';

import type { OrderIntakeInput } from './order-intake.types';

/** Fixed field ordering makes hashes independent of JSON object property ordering. */
export function hashOrderPayload(input: OrderIntakeInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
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
        items: input.items.map(({ productId, qty, unitPrice }) => ({
          productId,
          qty,
          unitPrice,
        })),
      }),
    )
    .digest('hex');
}
