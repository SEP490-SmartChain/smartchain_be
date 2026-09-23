export interface Product {
  readonly id: string;
  readonly sku: string;
  readonly name: string;
  readonly weightG: number;
  readonly lengthCm: string;
  readonly widthCm: string;
  readonly heightCm: string;
  readonly declaredValue: string;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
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
