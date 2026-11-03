export interface Product {
  readonly barcode?: string | null;
  readonly declaredCostVnd?: string | null;
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly weightG: number;
  readonly lengthCm: string;
  readonly widthCm: string;
  readonly heightCm: string;
  readonly declaredValue: string;
  readonly isActive: boolean;
  readonly trackLot?: boolean;
  readonly trackExpiry?: boolean;
  readonly manufactureRequired?: boolean;
  readonly shelfLifeDays?: number | null;
  readonly minInboundShelfLifePct?: string;
  readonly minOutboundDays?: number;
  readonly nearExpiryDays?: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ProductOutstandingWork {
  readonly stockUnits: number;
  readonly openOrders: number;
}
export interface ProductDeactivationResult {
  readonly product: Product;
  readonly outstanding: ProductOutstandingWork;
}

export interface ProductPage {
  readonly items: readonly Product[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

export interface ProductListFilter {
  readonly limit: number;
  readonly cursor?: string;
  readonly search?: string;
  readonly isActive?: boolean;
}

/**
 * Thuộc tính SKU được phép sửa theo SRS Report 3 §3.9.1. Mã SKU bất biến nên
 * không có mặt ở đây.
 */
export interface ProductChanges {
  readonly barcode?: string | null;
  readonly declaredCostVnd?: string | null;
  readonly name: string;
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly declaredValue: number;
  readonly isActive: boolean;
}

export interface ProductUpdate {
  readonly id: string;
  readonly expectedUpdatedAt: Date;
  readonly changes: ProductChanges;
}

export type ProductUpdateResult =
  | { readonly status: 'UPDATED'; readonly product: Product }
  | { readonly status: 'NOT_FOUND' }
  | { readonly status: 'STALE' };

/**
 * Một SKU do Sales Channel System (ERP/POS/website) đồng bộ sang — FE-23.
 * Thuộc tính bắt buộc luôn được ghi; thuộc tính tuỳ chọn chỉ ghi khi ERP gửi
 * (`undefined` = giữ nguyên giá trị hiện có hoặc mặc định của DB khi tạo mới).
 */
export interface ProductSyncItem {
  readonly sku: string;
  readonly name: string;
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly declaredValue: number;
  readonly isActive?: boolean;
  readonly isFragile?: boolean;
  readonly containsLiquid?: boolean;
  readonly containsBattery?: boolean;
  readonly isMagnetic?: boolean;
  readonly isDangerousGoods?: boolean;
  /** `null` xoá mã hàng nguy hiểm hiện có. */
  readonly dangerousGoodsCode?: string | null;
}

/** Trạng thái đang lưu của một SKU; cột DECIMAL dạng chuỗi đúng 2 chữ số thập phân. */
export interface ProductSyncSnapshot {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly weightG: number;
  readonly lengthCm: string;
  readonly widthCm: string;
  readonly heightCm: string;
  readonly declaredValue: string;
  readonly isActive: boolean;
  readonly isFragile: boolean;
  readonly containsLiquid: boolean;
  readonly containsBattery: boolean;
  readonly isMagnetic: boolean;
  readonly isDangerousGoods: boolean;
  readonly dangerousGoodsCode: string | null;
}

export type ProductSyncChanges = Partial<Omit<ProductSyncItem, 'sku'>>;

export interface ProductLotConfiguration {
  readonly trackLot: boolean;
  readonly trackExpiry: boolean;
  readonly manufactureRequired?: boolean;
  readonly shelfLifeDays: number | null;
  readonly minInboundShelfLifePct: number;
  readonly minOutboundDays: number;
  readonly nearExpiryDays: number;
}

export type CreateProductInput = ProductSyncItem &
  ProductLotConfiguration & {
    readonly barcode?: string | null;
    readonly declaredCostVnd?: string | null;
  };
export type ProductCreateResult = {
  readonly status: 'CREATED' | 'UNCHANGED' | 'DUPLICATE';
  readonly product: Product;
};
export interface ProductImportRow {
  readonly row: number;
  readonly sku: string | null;
  readonly status: 'CREATED' | 'UNCHANGED' | 'INVALID' | 'DUPLICATE';
  readonly id?: string;
  readonly fields?: readonly string[];
}
export interface ProductImportResult {
  readonly items: readonly ProductImportRow[];
  readonly created: number;
  readonly unchanged: number;
  readonly rejected: number;
}

export type ProductSyncStatus = 'CREATED' | 'UPDATED' | 'UNCHANGED';

export interface ProductSyncItemResult {
  readonly sku: string;
  readonly id: string;
  readonly status: ProductSyncStatus;
}

export interface ProductSyncResult {
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly items: readonly ProductSyncItemResult[];
}
