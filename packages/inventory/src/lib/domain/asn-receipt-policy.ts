import type { Prisma } from '@prisma/client';
import { ApplicationError } from '@orca/shared';

export interface AsnReceiptPolicy {
  readonly source: 'SUBMITTED_SNAPSHOT' | 'LEGACY_LIVE' | 'APPROVED_ADJUSTMENT';
  readonly trackLot: boolean;
  readonly manufactureRequired: boolean;
  readonly trackExpiry: boolean;
  readonly shelfLifeDays: number | null;
  readonly minInboundShelfLifePct: number;
  readonly minOutboundDays: number;
  readonly nearExpiryDays: number;
}

export function requireAsnReceiptPolicy(
  policy: AsnReceiptPolicy | null | undefined,
): AsnReceiptPolicy {
  if (!policy) {
    throw new ApplicationError({
      category: 'CONFLICT',
      code: 'INBOUND.ASN_POLICY_UNAVAILABLE',
      message: 'The receipt policy for this ASN and SKU is unavailable.',
    });
  }
  return policy;
}

export async function readAsnReceiptPolicy(
  tx: Prisma.TransactionClient,
  asnId: string,
  productId: string,
): Promise<AsnReceiptPolicy> {
  const [row] = await tx.$queryRaw<{ policy: AsnReceiptPolicy | null }[]>`
    SELECT public.orca_asn_receipt_policy(${asnId}::uuid,${productId}::uuid) AS policy
  `;
  return requireAsnReceiptPolicy(row?.policy);
}
