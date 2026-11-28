import type { OrderPaymentBreakdown } from './order-intake.types';
import type {
  AutoCodView,
  AutoParcelCodView,
  ExcelShipPolicy,
} from './excel-ship-policy';

export interface SellerOrderSummary {
  dispatchReviewState?: 'AWAITING_INITIAL' | 'AWAITING_PACKED' | null;
  kind?: 'SALES' | 'WITHDRAWAL';
  collectionMode?: 'DIRECT';
  excelShipPolicy?: ExcelShipPolicy;
  autoCod?: AutoCodView;
  paymentBreakdown?:
    | OrderPaymentBreakdown
    | {
        discountAmount: string;
        goodsPaidAmount: string;
        shippingChargeAmount: null;
        shippingPaidAmount: null;
      }
    | null;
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
  deliveryTier?: 'ECONOMY' | 'BALANCED' | 'EXPRESS';
}

export interface SellerOrderPage {
  items: SellerOrderSummary[];
  pagination: { limit: number; hasNext: boolean; nextCursor: string | null };
}

export interface SellerOrderDetail extends SellerOrderSummary {
  backorderReminder?: boolean;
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
    allocationCost?: {
      extraShippingFeeVnd: string | null;
      savedGoodsValueVnd: string | null;
      globalOptimum: false;
    };
    allocation?: {
      reason: string | null;
      ruleVersion: number | null;
      lots: {
        sku: string | null;
        lotCode: string;
        expiresOn: string | null;
        binCode: string;
        qty: number;
      }[];
    };
    id: string;
    warehouseId: string;
    warehouseName?: string | null;
    sequenceNo: number;
    status: string;
    codAmount?: string;
    autoCod?: AutoParcelCodView;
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
      latestEvent: {
        standardStatus: string;
        eventTime: Date;
        isApplied: boolean;
      } | null;
    }[];
  }[];
}
