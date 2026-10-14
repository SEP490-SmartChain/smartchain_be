import { Workbook, type CellValue } from 'exceljs';

import { orderIntakeError } from './order-intake.errors';
import { readFriendlyOrders } from './friendly-order-workbook';
import type { OrderImportIssue } from './order-import-issues';

export const ORDER_IMPORT_MAX_BYTES = 1024 * 1024;
export const ORDER_IMPORT_MAX_ROWS = 100;
export const ORDER_IMPORT_COLUMNS = [
  'rowId',
  'externalOrderCode',
  'sourceChannel',
  'recipientName',
  'recipientPhone',
  'recipientAddress',
  'toProvinceCode',
  'toWardCode',
  'codAmount',
  'declaredValue',
  'customerShippingFee',
  'shippingFeePayer',
  'items',
] as const;

// Inspect ZIP metadata before inflation: a small compressed file may expand far beyond upload limits.
function validateArchive(bytes: Buffer): void {
  if (!bytes.length || bytes.length > ORDER_IMPORT_MAX_BYTES)
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Upload an XLSX workbook up to 1 MiB.',
    );
  let end = -1;
  for (
    let offset = bytes.length - 22;
    offset >= Math.max(0, bytes.length - 65557);
    offset--
  ) {
    if (bytes.readUInt32LE(offset) === 0x06054b50) {
      end = offset;
      break;
    }
  }
  if (end < 0)
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Upload a valid XLSX workbook.',
    );
  const count = bytes.readUInt16LE(end + 10);
  let offset = bytes.readUInt32LE(end + 16);
  let expanded = 0;
  if (count > 200 || count === 0)
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'The workbook has too many archive entries.',
    );
  for (let index = 0; index < count; index++) {
    if (
      offset + 46 > end ||
      bytes.readUInt32LE(offset) !== 0x02014b50 ||
      (bytes.readUInt16LE(offset + 8) & 1) !== 0
    )
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'Encrypted or malformed workbooks are not supported.',
      );
    expanded += bytes.readUInt32LE(offset + 24);
    if (expanded > 20 * 1024 * 1024)
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'The expanded workbook exceeds 20 MiB.',
      );
    offset +=
      46 +
      bytes.readUInt16LE(offset + 28) +
      bytes.readUInt16LE(offset + 30) +
      bytes.readUInt16LE(offset + 32);
  }
  if (offset !== end)
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Unsupported workbook archive format.',
    );
}

function cellText(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  // Codes, phone and money must be text so Excel never loses leading zeroes or rounds VND.
  throw orderIntakeError(
    'ORDERS.INVALID_CELL',
    'VALIDATION',
    'Use text cells; formulas, numbers and links are not supported.',
  );
}

export interface OrderWorkbookRow {
  readonly issues?: readonly OrderImportIssue[];
  readonly format?: 'friendly';
  readonly excelRows?: readonly number[];
  readonly row: number;
  readonly rowId: string;
  readonly payload: unknown;
  readonly invalidFields: readonly string[];
}

export async function readOrderWorkbook(
  bytes: Buffer,
): Promise<OrderWorkbookRow[]> {
  validateArchive(bytes);
  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(Uint8Array.from(bytes).buffer);
  } catch {
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'The XLSX workbook could not be read.',
    );
  }
  const friendly = workbook.getWorksheet('Don hang');
  if (friendly) {
    if (
      workbook.worksheets.some(
        (sheet) =>
          !['Don hang', 'Huong dan', 'San pham', 'Dia chi'].includes(
            sheet.name,
          ),
      )
    )
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'Use the seller template.',
      );
    const rows = readFriendlyOrders(friendly);
    if (!rows.length)
      throw orderIntakeError(
        'ORDERS.EMPTY_WORKBOOK',
        'VALIDATION',
        'The workbook contains no order rows.',
      );
    return rows;
  }
  const sheet = workbook.getWorksheet('Orders');
  if (
    !sheet ||
    workbook.worksheets.length !== 1 ||
    sheet.rowCount > ORDER_IMPORT_MAX_ROWS + 1 ||
    sheet.columnCount > ORDER_IMPORT_COLUMNS.length
  )
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Use the Orders template with at most 100 rows and one sheet.',
    );
  if (
    !ORDER_IMPORT_COLUMNS.every(
      (name, index) => sheet.getRow(1).getCell(index + 1).value === name,
    )
  )
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'The workbook columns do not match the Orders template.',
    );
  const rows: OrderWorkbookRow[] = [];
  for (let row = 2; row <= sheet.rowCount; row++) {
    const values: Record<string, unknown> = {};
    const invalidFields: string[] = [];
    for (const [index, name] of ORDER_IMPORT_COLUMNS.entries()) {
      try {
        values[name] = cellText(sheet.getRow(row).getCell(index + 1).value);
      } catch {
        invalidFields.push(name);
      }
    }
    if (
      !invalidFields.length &&
      Object.values(values).every((value) => value === '')
    )
      continue;
    const rowId = typeof values['rowId'] === 'string' ? values['rowId'] : '';
    delete values['rowId'];
    try {
      values['items'] = JSON.parse(
        typeof values['items'] === 'string' ? values['items'] : '',
      );
    } catch {
      invalidFields.push('items');
    }
    rows.push({ row, rowId, payload: values, invalidFields });
  }
  if (!rows.length)
    throw orderIntakeError(
      'ORDERS.EMPTY_WORKBOOK',
      'VALIDATION',
      'The workbook contains no order rows.',
    );
  return rows;
}

export async function orderWorkbookTemplate(): Promise<{
  fileName: string;
  contentBase64: string;
}> {
  const workbook = new Workbook();
  const sheet = workbook.addWorksheet('Orders');
  sheet.addRow([...ORDER_IMPORT_COLUMNS]);
  sheet.getCell('M1').note =
    'Nhập mã SKU trong danh mục của bạn, không cần UUID. Ví dụ items: [{"sku":"AO-001","qty":1,"unitPrice":"100000"}]. Giữ đúng chữ hoa/thường của mã SKU.';
  sheet.columns.forEach((column) => {
    column.width = 24;
    column.numFmt = '@';
  });
  const bytes = await workbook.xlsx.writeBuffer();
  return {
    fileName: 'orca-orders.xlsx',
    contentBase64: Buffer.from(bytes).toString('base64'),
  };
}
