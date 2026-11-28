import type { ExcelShipPolicy } from './excel-ship-policy';

export const ORDER_RECEIVED_EVENT = 'order.received';
export const ORDER_NORMALIZE_QUEUE = 'q.order.normalize';
export const ORDER_NORMALIZE_JOB = 'order_normalize';
export const ORDER_INGEST_SCOPE = 'orders:ingest:v1';

export interface OrderChannelPrincipal {
  readonly tenantId: string;
  readonly apiKeyId: string;
}

export interface OrderSellerPrincipal {
  readonly actorScope: 'TENANT';
  readonly tenantId: string;
  readonly sellerUserId: string;
  readonly action: 'orders.create';
}

export type OrderIntakePrincipal = OrderChannelPrincipal | OrderSellerPrincipal;

/** Seller-declared payment snapshot at intake, not a verified bank receipt. */
export interface OrderPaymentBreakdown {
  readonly discountAmount: string;
  readonly goodsPaidAmount: string;
  readonly shippingChargeAmount: string;
  readonly shippingPaidAmount: string;
}

export interface OrderIntakeInput {
  /** Metadata supplied by the detailed Excel parser after DTO validation. */
  readonly excelShipPolicy?: ExcelShipPolicy;
  /** Explicit total recipient collection, including any buyer freight. Never added to legacy COD. */
  readonly collectionAmount?: string;
  readonly deliveryNote?: string;
  readonly deliveryTier?: 'ECONOMY' | 'BALANCED' | 'EXPRESS';
  readonly paymentBreakdown?: OrderPaymentBreakdown;
  readonly externalOrderCode: string;
  readonly sourceChannel: string;
  readonly recipientName: string;
  readonly recipientPhone: string;
  readonly recipientAddress: string;
  readonly toProvinceCode: string;
  readonly toWardCode: string;
  readonly codAmount: string;
  readonly declaredValue: string;
  readonly customerShippingFee: string;
  readonly shippingFeePayer: 'SENDER' | 'RECIPIENT';
  readonly items: readonly {
    readonly productId: string;
    readonly qty: number;
    readonly unitPrice: string;
  }[];
}

export interface OrderAccepted {
  readonly replayed?: boolean;
  readonly orderId: string;
  readonly status: 'RECEIVED';
}

export interface NormalizeOrderJob {
  readonly orderId: string;
  readonly tenantId: string;
  readonly eventId: string;
}
