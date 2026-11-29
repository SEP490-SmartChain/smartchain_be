import ExcelJS from 'exceljs';

import { ApplicationError } from '@orca/shared';

import { SETTLEMENT_CSV_V1_HEADER } from './settlement-file';

const SETTLEMENT_HEADERS = SETTLEMENT_CSV_V1_HEADER.split(',');

const FRIENDLY_HEADERS: readonly string[] = [
  'Mã đợt đối soát',
  'Mã vận đơn',
  'Trạng thái',
  'Tiền COD thu hộ (VND)',
  'Phí giao hàng (VND)',
  'Phí hoàn hàng (VND)',
  'Thực nhận (VND)',
];

const HEADER_NOTES: readonly string[] = [
  'Mã đợt đối soát do bạn đặt (ví dụ: GHTK-20261122).',
  'Mã vận đơn (tracking code) trên ORCA hoặc Mã đơn hàng của hãng.',
  'Nhập "Đã giao" hoặc "Hoàn hàng" (cũng hỗ trợ DELIVERED / RETURNED).',
  'Tiền COD hãng đã thu hộ (số nguyên VND, >= 0).',
  'Tổng phí giao hàng & phụ phí chiều đi (số nguyên VND, >= 0).',
  'Tổng phí hoàn hàng / lưu kho chiều về (số nguyên VND, >= 0).',
  'Tiền thực nhận về = Tiền COD thu hộ - Phí giao hàng - Phí hoàn hàng.',
];

const GUIDE_ROWS: ReadonlyArray<readonly [string, string, string, string]> = [
  [
    'Mã đợt đối soát',
    'Mã kỳ/đợt đối soát',
    'Chữ/số, vd: BATCH-001',
    'Tự đặt theo kỳ thanh toán',
  ],
  [
    'Mã vận đơn',
    'Mã vận đơn cần đối chiếu',
    'Mã vận đơn trên ORCA',
    'Cột "Mã đơn hàng"',
  ],
  [
    'Trạng thái',
    'Trạng thái giao hàng',
    'Đã giao hoặc Hoàn hàng',
    'Giao thành công -> Đã giao; Hoàn/trả -> Hoàn hàng',
  ],
  [
    'Tiền COD thu hộ (VND)',
    'Tiền thu hộ khách hàng',
    'Số nguyên VND (>= 0)',
    'Cột "Tiền CoD"',
  ],
  [
    'Phí giao hàng (VND)',
    'Tổng phí giao & phụ phí',
    'Số nguyên VND (>= 0)',
    'Cộng Phí giao hàng + Khai giá + Dễ vỡ + ... - Khuyến mãi',
  ],
  [
    'Phí hoàn hàng (VND)',
    'Tổng phí hoàn hàng',
    'Số nguyên VND (>= 0)',
    'Cộng Phí hoàn hàng + Phí xuất trả lại + Phí lưu kho',
  ],
  [
    'Thực nhận (VND)',
    'Tiền thực nhận về',
    'Tự tính = D - E - F (có thể âm)',
    'COD thu hộ - Phí giao hàng - Phí hoàn hàng',
  ],
];

const RETURN_FEE_KEYS = [
  'phi hoan hang',
  'phi xuat tra lai',
  'phi doi dia chi tra hang',
  'phi luu kho',
];

function invalidExcel(reason: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'RECONCILIATION.INVALID_SETTLEMENT_FILE',
    message: 'The settlement file does not match a supported schema.',
    details: { reason },
  });
}

function normalizeLabel(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    if ('result' in value && value.result !== undefined) {
      return cellToString(value.result as ExcelJS.CellValue);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
  }
  return String(value)
    .replace(/[\r\n,]/g, '')
    .trim();
}

function parseVndBigInt(value: ExcelJS.CellValue): bigint {
  const raw = cellToString(value).replace(/[^0-9-]/g, '');
  if (!raw || raw === '-') return 0n;
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
}

function mapStatusToCanonical(rawStatus: string): 'DELIVERED' | 'RETURNED' {
  const norm = normalizeLabel(rawStatus);
  if (
    norm.includes('hoan') ||
    norm.includes('tra hang') ||
    norm.includes('returned')
  ) {
    return 'RETURNED';
  }
  return 'DELIVERED';
}

export function isXlsxFile(fileName: string, bytes: Uint8Array): boolean {
  if (fileName.toLowerCase().endsWith('.xlsx')) return true;
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

function isFriendlyTemplateSheet(sheet: ExcelJS.Worksheet): boolean {
  const row = sheet.getRow(1);
  const col1 = normalizeLabel(cellToString(row.getCell(1).value));
  const col2 = normalizeLabel(cellToString(row.getCell(2).value));
  return col1 === 'ma dot doi soat' && col2 === 'ma van don';
}

function convertFriendlyTemplateToCsv(sheet: ExcelJS.Worksheet): Uint8Array {
  const lines: string[] = [SETTLEMENT_CSV_V1_HEADER];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const batchId =
      cellToString(row.getCell(1).value).replace(/[^A-Za-z0-9._-]/g, '') ||
      'BATCH-001';
    const waybill = cellToString(row.getCell(2).value)
      .replace(/[^A-Za-z0-9._-]/g, '')
      .slice(0, 64);
    if (!waybill) continue;

    const status = mapStatusToCanonical(cellToString(row.getCell(3).value));
    let cod = parseVndBigInt(row.getCell(4).value);
    if (cod < 0n) cod = 0n;
    let shipping = parseVndBigInt(row.getCell(5).value);
    if (shipping < 0n) shipping = 0n;
    let returned = parseVndBigInt(row.getCell(6).value);
    if (returned < 0n) returned = 0n;

    const netCell = cellToString(row.getCell(7).value);
    const net = netCell
      ? parseVndBigInt(row.getCell(7).value)
      : cod - shipping - returned;

    lines.push(
      `1,${batchId},${waybill},${status},${cod.toString()},${shipping.toString()},${returned.toString()},${net.toString()}`,
    );
  }
  if (lines.length < 2) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'RECONCILIATION.EMPTY_SETTLEMENT_ROWS',
      message: 'The GHTK statement contains no order rows to reconcile.',
      details: { reason: 'NO_ROWS' },
    });
  }
  return new TextEncoder().encode(lines.join('\n'));
}

interface GhtkColumns {
  headerRowIdx: number;
  waybillCol: number;
  statusCol: number;
  codCol: number;
  promoCol: number;
  shippingFeeCols: number[];
  returnFeeCols: number[];
}

function detectGhtkColumns(sheet: ExcelJS.Worksheet): GhtkColumns | null {
  const scanLimit = Math.min(sheet.rowCount, 30);
  for (let r = 1; r <= scanLimit; r++) {
    const row = sheet.getRow(r);
    const colCount = Math.min(row.cellCount || sheet.columnCount, 50);
    let waybillCol = -1;
    let statusCol = -1;
    let codCol = -1;
    let promoCol = -1;
    const shippingFeeCols: number[] = [];
    const returnFeeCols: number[] = [];

    for (let c = 1; c <= colCount; c++) {
      const label = normalizeLabel(cellToString(row.getCell(c).value));
      if (!label) continue;
      if (label === 'ma don hang') {
        waybillCol = c;
      } else if (label === 'trang thai don hang') {
        statusCol = c;
      } else if (label === 'tien cod') {
        codCol = c;
      } else if (label === 'khuyen mai') {
        promoCol = c;
      } else if (RETURN_FEE_KEYS.some((key) => label.includes(key))) {
        returnFeeCols.push(c);
      } else if (label.startsWith('phi ')) {
        shippingFeeCols.push(c);
      }
    }

    if (waybillCol > 0 && codCol > 0 && shippingFeeCols.length > 0) {
      return {
        headerRowIdx: r,
        waybillCol,
        statusCol,
        codCol,
        promoCol,
        shippingFeeCols,
        returnFeeCols,
      };
    }
  }
  return null;
}

function convertGhtkSheetToCsv(
  sheet: ExcelJS.Worksheet,
  cols: GhtkColumns,
): Uint8Array {
  const lines: string[] = [SETTLEMENT_CSV_V1_HEADER];
  const batchId = `GHTK-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;

  for (let r = cols.headerRowIdx + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const firstCell = normalizeLabel(cellToString(row.getCell(1).value));
    const secondCell = normalizeLabel(cellToString(row.getCell(2).value));
    if (
      firstCell === 'tong' ||
      secondCell === 'tong' ||
      firstCell === 'boi hoan'
    ) {
      break;
    }

    const waybill = cellToString(row.getCell(cols.waybillCol).value)
      .replace(/[^A-Za-z0-9._-]/g, '')
      .slice(0, 64);
    if (!waybill) continue;

    const status =
      cols.statusCol > 0
        ? mapStatusToCanonical(cellToString(row.getCell(cols.statusCol).value))
        : 'DELIVERED';

    let cod = parseVndBigInt(row.getCell(cols.codCol).value);
    if (cod < 0n) cod = 0n;

    let shipping = 0n;
    for (const c of cols.shippingFeeCols) {
      const fee = parseVndBigInt(row.getCell(c).value);
      if (fee > 0n) shipping += fee;
    }
    if (cols.promoCol > 0) {
      const promo = parseVndBigInt(row.getCell(cols.promoCol).value);
      if (promo > 0n) shipping = shipping > promo ? shipping - promo : 0n;
    }

    let returned = 0n;
    for (const c of cols.returnFeeCols) {
      const fee = parseVndBigInt(row.getCell(c).value);
      if (fee > 0n) returned += fee;
    }

    const net = cod - shipping - returned;
    lines.push(
      `1,${batchId},${waybill},${status},${cod.toString()},${shipping.toString()},${returned.toString()},${net.toString()}`,
    );
  }

  if (lines.length < 2) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'RECONCILIATION.EMPTY_SETTLEMENT_ROWS',
      message: 'The GHTK statement contains no order rows to reconcile.',
      details: { reason: 'NO_ROWS' },
    });
  }
  return new TextEncoder().encode(lines.join('\n'));
}

/**
 * Converts an uploaded .xlsx workbook (Vietnamese template, GHTK statement, or legacy 8-column
 * format) into canonical ORCA CSV v1 UTF-8 bytes.
 */
export async function xlsxBytesToSettlementCsvBytes(
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  try {
    const buffer = Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    );
    await workbook.xlsx.load(
      buffer as unknown as Parameters<typeof workbook.xlsx.load>[0],
    );
  } catch {
    throw invalidExcel('INVALID_XLSX');
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) throw invalidExcel('NO_ROWS');

  if (isFriendlyTemplateSheet(sheet)) {
    return convertFriendlyTemplateToCsv(sheet);
  }

  const ghtkColumns = detectGhtkColumns(sheet);
  if (ghtkColumns) {
    return convertGhtkSheetToCsv(sheet, ghtkColumns);
  }

  const lines: string[] = [];
  for (let rowIdx = 1; rowIdx <= sheet.rowCount; rowIdx++) {
    const row = sheet.getRow(rowIdx);
    const cells: string[] = [];
    let hasValue = false;
    for (let colIdx = 1; colIdx <= SETTLEMENT_HEADERS.length; colIdx++) {
      const text = cellToString(row.getCell(colIdx).value);
      if (text.length > 0) hasValue = true;
      cells.push(text);
    }
    if (hasValue) lines.push(cells.join(','));
  }

  if (lines.length < 2) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'RECONCILIATION.EMPTY_SETTLEMENT_ROWS',
      message: 'The GHTK statement contains no order rows to reconcile.',
      details: { reason: 'NO_ROWS' },
    });
  }
  return new TextEncoder().encode(lines.join('\n'));
}

/** Generates the downloadable .xlsx template with user-friendly Vietnamese headers and guide sheet. */
export async function buildSettlementTemplateBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Đối soát');

  const headerRow = sheet.addRow([...FRIENDLY_HEADERS]);
  headerRow.font = { bold: true };
  headerRow.eachCell((cell, colNumber) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };
    const note = HEADER_NOTES[colNumber - 1];
    if (note) cell.note = note;
  });

  sheet.addRow([
    'BATCH-001',
    'WAYBILL_SAMPLE_01',
    'Đã giao',
    500000,
    30000,
    0,
    { formula: 'D2-E2-F2', result: 470000 },
  ]);
  sheet.addRow([
    'BATCH-001',
    'WAYBILL_SAMPLE_02',
    'Hoàn hàng',
    0,
    25000,
    15000,
    { formula: 'D3-E3-F3', result: -40000 },
  ]);

  const widths = [18, 24, 15, 24, 22, 22, 18];
  sheet.columns.forEach((col, index) => {
    col.width = widths[index] ?? 18;
  });

  const guide = workbook.addWorksheet('Hướng dẫn');
  const guideHeader = guide.addRow([
    'Tên cột',
    'Ý nghĩa',
    'Giá trị hợp lệ',
    'Quy đổi từ file GHTK',
  ]);
  guideHeader.font = { bold: true };
  guideHeader.eachCell((cell) => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };
  });
  for (const row of GUIDE_ROWS) {
    guide.addRow([...row]);
  }
  guide.addRow([]);
  const tipRow = guide.addRow([
    'Mẹo nhanh:',
    'Nếu bạn có sẵn file Excel "Biên bản thanh toán đơn hàng" tải từ GHTK, bạn có thể tải thẳng file đó lên ORCA mà không cần tự nhập lại theo mẫu này.',
  ]);
  tipRow.font = { italic: true };
  [24, 26, 30, 52].forEach((width, index) => {
    const col = guide.getColumn(index + 1);
    col.width = width;
  });

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
