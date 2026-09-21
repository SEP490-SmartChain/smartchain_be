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
