import { Workbook, type Worksheet } from 'exceljs';

import {
  PAYMENT_TEMPLATE_COLUMNS,
  readFriendlyOrders,
} from './friendly-order-workbook';
import { orderIntakeError } from './order-intake.errors';
import type { OrderWorkbookRow } from './order-workbook';

const HEADERS = [
  'Mã đơn',
  'Người nhận',
  'Số điện thoại',
  'Địa chỉ',
  'Tỉnh/Thành phố',
  'Phường/Xã',
  'Sản phẩm',
  'Số lượng',
  'Đơn giá (VND)',
  'Giảm giá đơn (VND)',
  'Tiền hàng khách đã trả (VND)',
  'Phí giao hàng thu khách (VND)',
  'Phí giao hàng khách đã trả (VND)',
  'Người trả phí',
  'Gửi đơn',
  'Trạng thái ORCA',
  'Thông báo',
  'Tham chiếu ORCA',
  '_orca_payment_version',
  '_orca_sheet_version',
];

/** Upload confirmation replaces the live connector's ready flag; result cells are never trusted. */
export function readSellerSheetWorkbook(sheet: Worksheet): OrderWorkbookRow[] {
  if (
    sheet.columnCount !== HEADERS.length ||
    sheet.rowCount > 10001 ||
    !HEADERS.every(
      (header, index) => sheet.getCell(1, index + 1).value === header,
    )
  ) {
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Use the current Google Sheets template with one product per row.',
    );
  }
  const book = new Workbook();
  const normalized = book.addWorksheet('Don hang');
  normalized.addRow(PAYMENT_TEMPLATE_COLUMNS);
  const seen = new Set<string>();
  const physicalRows: number[] = [];
  let count = 0;
  for (let row = 2; row <= sheet.rowCount; row++) {
    const source = sheet.getRow(row);
    const cells = Array.from(
      { length: 14 },
      (_, index) => source.getCell(index + 1).value,
    );
    // Prepared codes, flags and previous writeback alone do not constitute an order.
    if (cells.slice(1).every((value) => value == null || value === ''))
      continue;
    if (
      ++count > 100 ||
      String(source.getCell(19).value) !== '2' ||
      String(source.getCell(20).value) !== '3'
    ) {
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'Use at most 100 product rows from the current Google Sheets template.',
      );
    }
    const code = typeof cells[0] === 'string' ? cells[0].trim() : '';
    if (!seen.has(code)) {
      for (const index of [9, 10, 11, 12]) cells[index] ??= '0';
      for (const index of [9, 10, 11, 12])
        if (cells[index] === '') cells[index] = '0';
      seen.add(code);
      // Sheets defaults to sender-paid freight; do not infer a different policy on upload.
      if (!cells[13]) cells[13] = 'Shop miễn phí giao hàng';
    }
    physicalRows.push(row);
    normalized.addRow([...cells, '', 'Google Sheets', '']);
  }
  // The existing payment parser enforces the physical 100-row bound. Compact only for parsing,
  // then restore original row numbers for preview errors and multi-line order metadata.
  return readFriendlyOrders(normalized).map((order) => ({
    ...order,
    row: physicalRows[order.row - 2] ?? order.row,
    excelRows: order.excelRows?.map((row) => physicalRows[row - 2] ?? row),
  }));
}
