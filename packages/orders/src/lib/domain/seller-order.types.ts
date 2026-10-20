import type { OrderPaymentBreakdown } from './order-intake.types';

export interface SellerOrderSummary {
  collectionMode?: 'DIRECT';
  paymentBreakdown?: OrderPaymentBreakdown | null;
  id: string;
  externalOrderCode: string;
  sourceChannel: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  holdReason: string | null;
  version: number;
  codAmount?: string;
  totalAmount?: string;
  declaredValue?: string;
  customerShippingFee?: string;
  shippingFeePayer?: string;
}

export interface SellerOrderPage {
  items: SellerOrderSummary[];
  pagination: { limit: number; hasNext: boolean; nextCursor: string | null };
}

export interface SellerOrderDetail extends SellerOrderSummary {
  deliveryNote?: string | null;
  recipientName?: string;
  recipientPhone?: string;
  recipientAddress?: string;
  toProvinceCode?: string;
  toWardCode?: string;
  items: {
    productId: string;
    sku?: string | null;
    identitySource?: 'SNAPSHOT' | 'CURRENT_CATALOG';
    productName?: string | null;
    qty: number;
    unitPrice?: string;
  }[];
  provinceName?: string | null;
  wardName?: string | null;
  statusHistory: {
    fromStatus: string | null;
    toStatus: string;
    reason: string | null;
    changedAt: Date;
  }[];
  fulfillmentOrders: {
    id: string;
    warehouseId: string;
    warehouseName?: string | null;
    sequenceNo: number;
    status: string;
    codAmount?: string;
    items: {
      productId: string;
      sku?: string | null;
      identitySource?: 'SNAPSHOT' | 'CURRENT_CATALOG';
      productName?: string | null;
      qty: number;
    }[];
    parcels: { id: string; actualWeightG: number | null }[];
    shipments: {
      id: string;
      fulfillmentOrderId: string;
      trackingNumber: string | null;
      status: string;
      bookingState: string;
      active: boolean;
      direction: string;
    }[];
  }[];
}
