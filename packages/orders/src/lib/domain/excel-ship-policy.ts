export type ExcelShipPolicy =
  | { readonly mode: 'SHOP_PAYS' }
  | { readonly mode: 'CUSTOMER_FIXED'; readonly agreedFeeVnd: string }
  | { readonly mode: 'CUSTOMER_CARRIER_QUOTE' };

export interface AutoCodView {
  readonly state: 'PENDING' | 'PARTIAL' | 'FINAL';
  readonly goodsDueVnd: string;
  readonly fixedParcelCount: number;
  readonly parcelCount: number | null;
  readonly fixedCodSubtotalVnd: string;
  readonly finalOrderCodVnd: string | null;
}

export interface AutoParcelCodView {
  readonly goodsDueVnd: string;
  readonly quotedFeeVnd: string | null;
  readonly finalCodVnd: string | null;
  readonly approvalShipmentId: string | null;
}
