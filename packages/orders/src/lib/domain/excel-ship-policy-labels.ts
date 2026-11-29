import type { ExcelShipPolicy } from './excel-ship-policy';

export const EXCEL_SHIP_POLICY_LABELS = {
  SHOP_PAYS: 'Shop bao ship',
  CUSTOMER_FIXED: 'Khách trả mức shop đã báo',
  CUSTOMER_CARRIER_QUOTE: 'Khách trả theo báo giá DVVC',
} as const satisfies Record<ExcelShipPolicy['mode'], string>;
