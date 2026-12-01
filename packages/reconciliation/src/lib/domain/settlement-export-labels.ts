/** Workbook wording of the UC-142 reconciliation export. Data and amounts never change by language. */
export type SettlementExportLanguage = 'vi' | 'en';

/** Maps the request language to a supported workbook language; Vietnamese is the default. */
export function settlementExportLanguage(
  requested: string | undefined,
): SettlementExportLanguage {
  return requested?.trim().toLowerCase().startsWith('en') ? 'en' : 'vi';
}

type ColumnKey =
  | 'row'
  | 'tracking'
  | 'status'
  | 'discrepancies'
  | 'expectedFee'
  | 'actualFee'
  | 'feeDifference'
  | 'expectedCod'
  | 'collectedCod'
  | 'remittedCod'
  | 'codDifference'
  | 'withheld';

type MatchStatus =
  | 'AUTO_MATCHED'
  | 'MANUALLY_MATCHED'
  | 'NOT_FOUND'
  | 'AMBIGUOUS'
  | 'RETURN'
  | 'INVALID';

type Discrepancy =
  | 'NOT_FOUND'
  | 'AMBIGUOUS'
  | 'FREIGHT_MISMATCH'
  | 'COD_MISMATCH'
  | 'COLLECTION_REMITTANCE_MISMATCH'
  | 'RETURN'
  | 'INVALID';

interface SettlementExportLabels {
  readonly sheetName: string;
  readonly columns: Readonly<Record<ColumnKey, string>>;
  readonly statuses: Readonly<Record<MatchStatus, string>>;
  readonly discrepancies: Readonly<Record<Discrepancy, string>>;
}

export const SETTLEMENT_EXPORT_LABELS: Readonly<
  Record<SettlementExportLanguage, SettlementExportLabels>
> = {
  vi: {
    sheetName: 'Đối soát',
    columns: {
      row: 'Dòng',
      tracking: 'Mã vận đơn',
      status: 'Trạng thái khớp',
      discrepancies: 'Lý do lệch',
      expectedFee: 'Cước dự kiến (VND)',
      actualFee: 'Cước hãng thu (VND)',
      feeDifference: 'Chênh lệch cước (VND)',
      expectedCod: 'COD dự kiến (VND)',
      collectedCod: 'COD hãng thu (VND)',
      remittedCod: 'COD hãng chuyển về (VND)',
      codDifference: 'Chênh lệch COD (VND)',
      withheld: 'Cước hãng trừ vào COD (VND)',
    },
    statuses: {
      AUTO_MATCHED: 'Khớp tự động',
      MANUALLY_MATCHED: 'Khớp thủ công',
      NOT_FOUND: 'Không tìm thấy vận đơn',
      AMBIGUOUS: 'Trùng mã vận đơn',
      RETURN: 'Đơn hoàn',
      INVALID: 'Dòng lỗi dữ liệu',
    },
    discrepancies: {
      NOT_FOUND: 'Không tìm thấy vận đơn',
      AMBIGUOUS: 'Nhiều vận đơn trùng mã',
      FREIGHT_MISMATCH: 'Lệch cước vận chuyển',
      COD_MISMATCH: 'Lệch tiền COD',
      COLLECTION_REMITTANCE_MISMATCH: 'Lệch COD thu hộ và chuyển về',
      RETURN: 'Đơn hoàn hàng',
      INVALID: 'Dòng dữ liệu không hợp lệ',
    },
  },
  en: {
    sheetName: 'Reconciliation',
    columns: {
      row: 'Row',
      tracking: 'Tracking number',
      status: 'Match status',
      discrepancies: 'Discrepancies',
      expectedFee: 'Expected freight (VND)',
      actualFee: 'Actual freight (VND)',
      feeDifference: 'Freight difference (VND)',
      expectedCod: 'Expected COD (VND)',
      collectedCod: 'Collected COD (VND)',
      remittedCod: 'Remitted COD (VND)',
      codDifference: 'COD difference (VND)',
      withheld: 'Freight withheld from COD (VND)',
    },
    statuses: {
      AUTO_MATCHED: 'Matched automatically',
      MANUALLY_MATCHED: 'Matched manually',
      NOT_FOUND: 'Shipment not found',
      AMBIGUOUS: 'Duplicate tracking number',
      RETURN: 'Return',
      INVALID: 'Invalid row',
    },
    discrepancies: {
      NOT_FOUND: 'Shipment not found',
      AMBIGUOUS: 'Several shipments share the tracking number',
      FREIGHT_MISMATCH: 'Freight mismatch',
      COD_MISMATCH: 'COD mismatch',
      COLLECTION_REMITTANCE_MISMATCH: 'Collected and remitted COD differ',
      RETURN: 'Returned parcel',
      INVALID: 'Invalid data row',
    },
  },
};

/** An unknown code is shown as stored instead of being hidden. */
export function settlementExportLabel(
  table: Readonly<Record<string, string>>,
  code: string,
): string {
  return table[code] ?? code;
}
