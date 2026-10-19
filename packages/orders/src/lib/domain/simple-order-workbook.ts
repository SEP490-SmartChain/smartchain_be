import { createHash, randomUUID } from 'node:crypto';
import { Workbook, type Worksheet } from 'exceljs';

import { friendlyOrderTemplate } from './friendly-order-workbook';
import { orderIntakeError } from './order-intake.errors';
import type { OrderWorkbookRow } from './order-workbook';

export const SIMPLE_ORDER_COLUMNS = [
  'Mã đơn',
  'Người nhận',
  'Số điện thoại',
  'Địa chỉ',
  'Tỉnh/Thành phố',
  'Phường/Xã',
  'Sản phẩm',
  'Số lượng',
  'Tổng thu hộ (VND)',
  'Giá trị khai báo (VND)',
  'Ghi chú giao hàng',
] as const;
export const SIMPLE_SHEET_COLUMNS = [
  ...SIMPLE_ORDER_COLUMNS,
  'Gửi đơn',
  'Trạng thái ORCA',
  'Thông báo',
  'Tham chiếu ORCA',
  '_orca_sheet_version',
] as const;

/** Only ordinary input cells are accepted; formulas/results never supply collection. */
export function readSimpleOrders(sheet: Worksheet): OrderWorkbookRow[] {
  const headers =
    sheet.name === 'Orders' ? SIMPLE_SHEET_COLUMNS : SIMPLE_ORDER_COLUMNS;
  if (
    sheet.rowCount > 10001 ||
    sheet.columnCount !== headers.length ||
    !headers.every((name, index) => sheet.getCell(1, index + 1).value === name)
  )
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Use the current direct-collection template.',
    );
  const groups = new Map<
    string,
    {
      first: string[];
      rows: number[];
      items: { sku: string; qty: number }[];
      invalid: string[];
    }
  >();
  let count = 0;
  for (let row = 2; row <= sheet.rowCount; row++) {
    const invalid: string[] = [];
    const values = SIMPLE_ORDER_COLUMNS.map((_, index) => {
      const value = sheet.getCell(row, index + 1).value;
      if (value == null) return '';
      if (typeof value === 'string') return value.trim();
      if (
        [7, 8, 9].includes(index) &&
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= 0
      )
        return String(value);
      invalid.push(index === 8 ? 'collectionAmount' : 'items');
      return '';
    });
    if (values.slice(1).every((value) => !value) && !invalid.length) continue;
    if (++count > 100)
      throw orderIntakeError(
        'ORDERS.INVALID_WORKBOOK',
        'VALIDATION',
        'Use at most 100 product rows.',
      );
    const code = values[0] ?? '';
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(code))
      invalid.push('externalOrderCode');
    if (sheet.name === 'Orders' && String(sheet.getCell(row, 16).value) !== '4')
      invalid.push('items');
    const key = code || `missing.${row}`;
    const existing = groups.get(key);
    if (
      existing &&
      [1, 2, 3, 4, 5, 8, 9, 10].some(
        (index) => values[index] && values[index] !== existing.first[index],
      )
    )
      invalid.push('collectionAmount');
    const qty = Number(values[7]);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000000) invalid.push('qty');
    const sku = (values[6] ?? '').split(' — ')[0]?.trim() ?? '';
    if (!sku) invalid.push('items');
    const group = existing ?? {
      first: values,
      rows: [],
      items: [],
      invalid: [],
    };
    group.rows.push(row);
    group.items.push({ sku, qty });
    group.invalid.push(...invalid);
    groups.set(key, group);
  }
  return [...groups.entries()].map(([code, group]) => {
    const v = group.first;
    if (!/^(0|[1-9]\d{0,11})$/.test(v[8] ?? ''))
      group.invalid.push('collectionAmount');
    if (v[9] && !/^(0|[1-9]\d{0,11})$/.test(v[9]))
      group.invalid.push('declaredValue');
    return {
      format: 'friendly',
      row: group.rows[0] ?? 2,
      excelRows: group.rows,
      rowId: `direct.${createHash('sha256').update(code).digest('hex')}`,
      invalidFields: [...new Set(group.invalid)],
      payload: {
        externalOrderCode: code,
        sourceChannel: sheet.name === 'Orders' ? 'Google Sheets' : 'excel',
        recipientName: v[1],
        recipientPhone: v[2],
        recipientAddress: v[3],
        toProvinceCode: v[4],
        toWardCode: v[5],
        collectionAmount: v[8],
        ...(v[9] ? { declaredValue: v[9] } : {}),
        ...(v[10] ? { deliveryNote: v[10] } : {}),
        items: group.items.sort((a, b) => a.sku.localeCompare(b.sku)),
      },
    };
  });
}

export async function simpleOrderTemplate(
  options: Parameters<typeof friendlyOrderTemplate>[0],
  live = false,
): Promise<{ fileName: string; contentBase64: string }> {
  const legacy = await friendlyOrderTemplate(options);
  const book = new Workbook();
  await book.xlsx.load(
    Uint8Array.from(Buffer.from(legacy.contentBase64, 'base64')).buffer,
  );
  const old = book.getWorksheet('Don hang');
  if (!old) throw new Error('Missing base order worksheet.');
  const sheet = book.addWorksheet(live ? 'Orders' : 'Nhap don', {
    views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }],
  });
  const headers = live ? SIMPLE_SHEET_COLUMNS : SIMPLE_ORDER_COLUMNS;
  sheet.columns = headers.map((header, index) => ({
    header,
    width: index === 6 ? 40 : index === 3 ? 36 : 25,
    hidden: live && index >= 14,
    style: { numFmt: [7, 8, 9].includes(index) ? '#,##0' : '@' },
  }));
  sheet.getRow(1).font = old.getRow(1).font;
  sheet.getRow(1).fill = old.getRow(1).fill;
  sheet.getRow(1).height = 45;
  sheet.getRow(1).alignment = { wrapText: true, vertical: 'middle' };
  for (let row = 2; row <= 101; row++) {
    sheet.getCell(row, 1).value =
      `ORCA-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
    for (const col of [5, 6, 7])
      sheet.getCell(row, col).dataValidation = {
        ...old.getCell(row, col).dataValidation,
      };
    if (live) {
      sheet.getCell(row, 12).value = 'Không';
      sheet.getCell(row, 12).dataValidation = {
        type: 'list',
        allowBlank: false,
        formulae: ['"Không,Có"'],
      };
      sheet.getCell(row, 16).value = '4';
    }
  }
  book.removeWorksheet(old.id);
  const guide = book.getWorksheet('Huong dan');
  if (guide) book.removeWorksheet(guide.id);
  const instructions = book.addWorksheet('Huong dan');
  instructions.getColumn(1).width = 110;
  for (const line of [
    'Mỗi dòng một sản phẩm. Cùng mã đơn để gom nhiều sản phẩm; người nhận, tổng thu hộ, khai giá và ghi chú chỉ điền ở dòng đầu.',
    'Tổng thu hộ là toàn bộ số tiền shipper cần thu, gồm phí giao hàng còn thu khách nếu có. Bắt buộc nhập số; nhập 0 nếu không thu tiền. Không để trống.',
    'Không cần đơn giá, giảm giá, tiền đã trả hoặc chọn bên trả cước. Cước ORCA thu shop theo hợp đồng, tách biệt tổng thu hộ.',
    'Khai giá để trống sẽ lấy tổng giá trị SKU trong danh mục lúc tiếp nhận. SKU phải có giá trị khai báo nguyên VND lớn hơn 0. Khai giá không phải COD hay cam kết bồi thường.',
    'Gói dịch vụ bao gồm lượt xử lý theo hợp đồng; cước vận chuyển tính riêng theo số đo kiện sau đóng gói.',
    'Giữ số điện thoại dạng văn bản để không mất số 0. Giữ nguyên mã đơn khi thử lại; không sửa đơn đã tiếp nhận.',
    live
      ? 'Điền đủ sản phẩm rồi chọn Gửi đơn = Có ở dòng đầu. ORCA quản lý kết nối; seller không cấu hình n8n/API key.'
      : 'Tải file lên ORCA, kiểm tra rồi xác nhận nhập. Mẫu Excel/Google Sheets cũ vẫn được hỗ trợ.',
  ]) {
    const row = instructions.addRow([line]);
    row.height = 55;
    row.alignment = { wrapText: true, vertical: 'middle' };
  }
  book.getWorksheet('San pham')?.spliceColumns(2, 1);
  book.views = [
    {
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
      activeTab: book.worksheets.indexOf(sheet),
      firstSheet: book.worksheets.indexOf(sheet),
      visibility: 'visible',
    },
  ];
  return {
    fileName: live ? 'orca-google-sheet.xlsx' : 'orca-orders.xlsx',
    contentBase64: Buffer.from(await book.xlsx.writeBuffer()).toString(
      'base64',
    ),
  };
}
