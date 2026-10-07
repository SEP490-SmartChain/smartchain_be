/** SS-1048: model names in the sprint contract map to the existing ORCA schema. */
export type {
  InboundShipment as Asn,
  InboundLine as AsnLine,
  InboundReceipt as Receipt,
  ReceivingRecord as ReceiptLine,
  InboundDiscrepancy as Discrepancy,
  PutawayTask,
} from '@prisma/client';

export const DISCREPANCY_TYPES = [
  'SHORT',
  'OVER',
  'DAMAGED',
  'SHORT_SHELF_LIFE',
] as const;
export type DiscrepancyType = (typeof DISCREPANCY_TYPES)[number];
