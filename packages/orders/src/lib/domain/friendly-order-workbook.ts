import { createHash, randomUUID } from 'node:crypto';
import { Workbook, type Worksheet, type CellValue } from 'exceljs';
import type { OrderLocation } from '@orca/catalog';
import type { OrderWorkbookRow } from './order-workbook';
import { orderIntakeError } from './order-intake.errors';
import { paymentIssue, type OrderImportIssue } from './order-import-issues';
import type { ExcelShipPolicy } from './excel-ship-policy';
import { EXCEL_SHIP_POLICY_LABELS } from './excel-ship-policy-labels';
import {
  styleOrderTemplate,
  writeOrderGuide,
} from './order-template-presentation';
import { ORDER_TOTAL_COLUMNS, writeOrderTotals } from './order-template-totals';

export const FRIENDLY_ORDER_COLUMNS = [
  'Mã đơn (không bắt buộc)',
  'Tên người nhận',
  'Số điện thoại',
  'Số nhà, tên đường',
  'Tỉnh/Thành phố',
  'Phường/Xã',
  'Sản phẩm',
  'Số lượng',
  'Đơn giá (VND)',
  'Tiền hàng còn phải thu (VND)',
  'Giá trị hàng (VND)',
  'Phí ship còn phải thu khách (VND)',
  'Người trả phí giao hàng',
  'Kênh bán hàng',
  '_orca_reference',
] as const;
const FIELDS = [
  'externalOrderCode',
  'recipientName',
  'recipientPhone',
  'recipientAddress',
  'toProvinceCode',
  'toWardCode',
  'items',
  'qty',
  'unitPrice',
  'codAmount',
  'declaredValue',
  'customerShippingFee',
  'shippingFeePayer',
  'sourceChannel',
  'rowId',
] as const;

function text(value: CellValue, index: number): string {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  // Only ordinary whole quantity/money numbers are safe to convert. Phone and codes stay text.
  if (
    [7, 8, 9, 10, 11].includes(index) &&
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0
  )
    return String(value);
  throw new Error('Invalid cell');
}

export function readFriendlyOrders(sheet: Worksheet): OrderWorkbookRow[] {
  if (sheet.getCell('J1').value === 'Giảm giá đơn (VND)')
    return readPaymentOrders(sheet);
  if (
    sheet.rowCount > 101 ||
    sheet.columnCount > FRIENDLY_ORDER_COLUMNS.length ||
    !FRIENDLY_ORDER_COLUMNS.slice(0, 14).every((name, i) => {
      const header = sheet.getRow(1).getCell(i + 1).value;
      return (
        header === name ||
        (i === 9 && header === 'Tiền thu hộ (VND)') ||
        (i === 11 && header === 'Phí giao hàng thu khách (VND)')
      );
    })
  ) {
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Use the downloadable seller order template.',
    );
  }
  const groups = new Map<
    string,
    {
      row: number;
      rowId: string;
      payload: Record<string, unknown>;
      invalidFields: string[];
      excelRows: number[];
      declaredBlank: boolean;
      codBlank: boolean;
    }
  >();
  for (let row = 2; row <= sheet.rowCount; row++) {
    const values: string[] = [];
    const invalid: string[] = [];
    for (let i = 0; i < FRIENDLY_ORDER_COLUMNS.length; i++) {
      try {
        values[i] = text(sheet.getRow(row).getCell(i + 1).value, i);
      } catch {
        values[i] = '';
        invalid.push(FIELDS[i] ?? 'items');
      }
    }
    if (!invalid.length && values.slice(0, 14).every((value) => !value))
      continue;
    const suppliedCode = values[0] ?? '';
    const reference = values[14] ?? '';
    if (
      !suppliedCode &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
        reference,
      )
    )
      invalid.push('rowId');
    const identity = suppliedCode
      ? `code.${suppliedCode}`
      : `ref.${reference || row}`;
    const digest = createHash('sha256').update(identity).digest('hex');
    const rowId = `friendly.${digest}`;
    const externalOrderCode =
      suppliedCode || `ORCA-${digest.slice(0, 12).toUpperCase()}`;
    const sku = (values[6] ?? '').split(' — ')[0]?.trim() ?? '';
    const qty = Number(values[7]);
    const price = values[8] ?? '';
    if (
      !/^\d+$/.test(values[7] ?? '') ||
      !Number.isSafeInteger(qty) ||
      qty < 1 ||
      qty > 1000000
    )
      invalid.push('qty');
    if (!/^(0|[1-9]\d{0,11})$/.test(price)) invalid.push('unitPrice');
    const suppliedPayer = values[12] ?? '';
    const payer =
      suppliedPayer === 'Người nhận' ||
      suppliedPayer === 'Khách trả phí giao hàng'
        ? 'RECIPIENT'
        : suppliedPayer === '' ||
            suppliedPayer === 'Người gửi' ||
            suppliedPayer === 'Shop miễn phí giao hàng'
          ? 'SENDER'
          : '';
    if (!payer) invalid.push('shippingFeePayer');
    if (payer === 'SENDER' && values[11] && values[11] !== '0')
      invalid.push('customerShippingFee');
    const payload: Record<string, unknown> = {
      externalOrderCode,
      recipientName: values[1],
      recipientPhone: values[2],
      recipientAddress: values[3],
      toProvinceCode: values[4],
      toWardCode: values[5],
      codAmount: values[9] || '0',
      declaredValue: values[10] || '0',
      customerShippingFee: values[11] || '0',
      shippingFeePayer: payer,
      sourceChannel: values[13] || 'Excel',
      items: [{ sku, qty, unitPrice: price }],
    };
    const existing = groups.get(identity);
    if (existing) {
      if (!suppliedCode) invalid.push('rowId');
      for (const i of [1, 2, 3, 4, 5, 9, 10, 11, 12, 13]) {
        const key = FIELDS[i];
        if (values[i] && key && payload[key] !== existing.payload[key])
          invalid.push(key);
      }
      (existing.payload['items'] as unknown[]).push({
        sku,
        qty,
        unitPrice: price,
      });
      existing.invalidFields.push(...invalid);
      existing.excelRows.push(row);
    } else {
      groups.set(identity, {
        row,
        rowId,
        payload,
        invalidFields: invalid,
        excelRows: [row],
        declaredBlank: !values[10],
        codBlank:
          !values[9] &&
          sheet.getRow(1).getCell(10).value === FRIENDLY_ORDER_COLUMNS[9],
      });
    }
  }
  return [...groups.values()].map((group) => {
    if (
      (group.declaredBlank || group.codBlank) &&
      !group.invalidFields.length
    ) {
      const items = group.payload['items'] as {
        qty: number;
        unitPrice: string;
      }[];
      const total = items
        .reduce(
          (sum, item) => sum + BigInt(item.qty) * BigInt(item.unitPrice),
          0n,
        )
        .toString();
      if (group.declaredBlank) group.payload['declaredValue'] = total;
      if (group.codBlank) group.payload['codAmount'] = total;
    }
    return {
      ...group,
      format: 'friendly' as const,
      invalidFields: [...new Set(group.invalidFields)],
    };
  });
}

// Explicit new headers distinguish the payment snapshot from legacy outstanding-only files.
export const PAYMENT_ORDER_COLUMNS = [
  ...FRIENDLY_ORDER_COLUMNS.slice(0, 9),
  'Giảm giá đơn (VND)',
  'Tiền hàng khách đã trả (VND)',
  'Phí giao hàng thu khách (VND)',
  'Phí giao hàng khách đã trả (VND)',
  'Người trả phí giao hàng',
  'Giá trị khai báo (VND)',
  'Kênh bán hàng',
  '_orca_reference',
];

// Old downloadable files remain valid; only the presentation labels change.
const PREVIOUS_TEMPLATE_ORDER_CODE =
  'Mã đơn (dùng chung cho đơn nhiều sản phẩm)';
export const PAYMENT_TEMPLATE_COLUMNS = [
  'Mã đơn của shop',
  'Tên người nhận *',
  'Số điện thoại *',
  'Số nhà, tên đường *',
  'Tỉnh/Thành phố *',
  'Phường/Xã *',
  'Sản phẩm / Mã SKU *',
  'Số lượng *',
  'Giá bán/đơn vị (VND)',
  'Giảm giá đơn (VND)',
  'Tiền hàng khách đã trả (VND)',
  'Phí giao hàng thu khách (VND)',
  'Phí giao hàng khách đã trả (VND)',
  'Chính sách phí giao hàng với khách',
  'Giá trị khai báo (VND, tùy chọn)',
  'Kênh bán hàng (tùy chọn)',
  '_orca_reference',
];

export const EXCEL_SHIP_POLICY_COLUMNS = [
  ...PAYMENT_TEMPLATE_COLUMNS.slice(0, 11),
  'Mức phí ship shop đã báo (VND)',
  'Chính sách phí giao hàng với khách *',
  ...PAYMENT_TEMPLATE_COLUMNS.slice(14),
];

const PAYMENT_AMOUNT_PATTERN = /^(0|[1-9]\d{0,11})$/;
const EXCEL_PAYMENT_FIELDS = [
  { field: 'discountAmount', column: 'J' },
  { field: 'goodsPaidAmount', column: 'K' },
  { field: 'shippingChargeAmount', column: 'L' },
  null,
  { field: 'declaredValue', column: 'N' },
] as const;

function readExcelShipPolicy(
  label: string,
  agreedFeeVnd: string,
): ExcelShipPolicy | undefined {
  if (label === EXCEL_SHIP_POLICY_LABELS.SHOP_PAYS)
    return { mode: 'SHOP_PAYS' };
  if (label === EXCEL_SHIP_POLICY_LABELS.CUSTOMER_FIXED)
    return { mode: 'CUSTOMER_FIXED', agreedFeeVnd };
  if (label === EXCEL_SHIP_POLICY_LABELS.CUSTOMER_CARRIER_QUOTE)
    return { mode: 'CUSTOMER_CARRIER_QUOTE' };
  return undefined;
}

export function readTemplatePrices(
  sheet?: Worksheet,
): ReadonlyMap<string, string | null> {
  const prices = new Map<string, string | null>();
  if (!sheet || sheet.getCell('B1').value !== 'Giá bán mặc định (VND)')
    return prices;
  if (sheet.rowCount > 5001 || sheet.columnCount > 3)
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Use at most 5,000 product prices in the seller template.',
    );
  for (let row = 2; row <= sheet.rowCount; row++) {
    const label = sheet.getCell(row, 1).value;
    if (typeof label !== 'string' || !label.trim()) continue;
    const sku = label.split(' — ')[0]?.trim() ?? '';
    let price: string | null;
    try {
      price = text(sheet.getCell(row, 2).value, 8);
      if (price && !/^(0|[1-9]\d{0,11})$/.test(price)) price = null;
    } catch {
      price = null;
    }
    prices.set(sku, prices.has(sku) ? null : price);
  }
  return prices;
}

function readPaymentOrders(sheet: Worksheet): OrderWorkbookRow[] {
  const hasShipPolicy =
    sheet.getCell('M1').value === EXCEL_SHIP_POLICY_COLUMNS[12];
  const inputColumns = hasShipPolicy
    ? EXCEL_SHIP_POLICY_COLUMNS
    : PAYMENT_ORDER_COLUMNS;
  const firstResultColumn = inputColumns.length + 1;
  const fullColumnCount = inputColumns.length + ORDER_TOTAL_COLUMNS.length;
  if (
    sheet.rowCount > 101 ||
    sheet.columnCount > fullColumnCount ||
    (sheet.columnCount >= firstResultColumn &&
      (sheet.columnCount !== fullColumnCount ||
        !ORDER_TOTAL_COLUMNS.every((header, index) => {
          const value = sheet.getCell(1, index + firstResultColumn).value;
          return (
            value === header || (index < 3 && value === `${header} (tự tính)`)
          );
        }))) ||
    !inputColumns.every((header, i) => {
      const value = sheet.getRow(1).getCell(i + 1).value;
      if (hasShipPolicy) return value === header;
      return (
        value === header ||
        value === PAYMENT_TEMPLATE_COLUMNS[i] ||
        (i === 0 && value === PREVIOUS_TEMPLATE_ORDER_CODE) ||
        (i === 10 && value === 'Tiền hàng đã thanh toán/đặt cọc (VND)') ||
        (i === 11 && value === 'Tổng phí giao hàng thỏa thuận (VND)')
      );
    })
  )
    throw orderIntakeError(
      'ORDERS.INVALID_WORKBOOK',
      'VALIDATION',
      'Use the downloadable payment template.',
    );
  const book = new Workbook();
  const legacy = book.addWorksheet('Legacy');
  legacy.addRow([...FRIENDLY_ORDER_COLUMNS]);
  const payments = new Map<number, string[]>();
  const prices = readTemplatePrices(sheet.workbook.getWorksheet('San pham'));
  const missingPrices = new Set<number>();
  const modern = [
    PAYMENT_TEMPLATE_COLUMNS[0],
    PREVIOUS_TEMPLATE_ORDER_CODE,
  ].includes(String(sheet.getCell('A1').value));
  const invalid = new Set<number>();
  const policyCells = new Map<number, string>();
  const rowIssues = new Map<number, OrderImportIssue[]>();
  const addRowIssue = (row: number, issue: OrderImportIssue) => {
    const issues = rowIssues.get(row) ?? [];
    issues.push({ ...issue, row });
    rowIssues.set(row, issues);
  };
  for (let row = 2; row <= sheet.rowCount; row++) {
    const source = sheet.getRow(row);
    const cells = Array.from(
      { length: 15 },
      (_, i) => source.getCell(i + 1).value,
    );
    const policyCell = source.getCell(hasShipPolicy ? 13 : 14).value;
    cells[12] = policyCell;
    cells[13] = source.getCell(hasShipPolicy ? 15 : 16).value;
    cells[14] = source.getCell(hasShipPolicy ? 16 : 17).value;
    const amounts = (
      hasShipPolicy ? [10, 11, 12, 0, 14] : [10, 11, 12, 13, 15]
    ).map((col, index) => {
      if (col === 0) return '';
      try {
        const amount = text(source.getCell(col).value, 9);
        if (amount && !PAYMENT_AMOUNT_PATTERN.test(amount)) {
          if (hasShipPolicy) throw new Error('Invalid payment amount');
          invalid.add(row);
        }
        return amount;
      } catch {
        invalid.add(row);
        const details = EXCEL_PAYMENT_FIELDS[index];
        if (hasShipPolicy && details)
          addRowIssue(row, { ...details, reason: 'MONEY' });
        return '';
      }
    });
    if (hasShipPolicy && policyCell != null && policyCell !== '') {
      const label = typeof policyCell === 'string' ? policyCell.trim() : '';
      const policy = readExcelShipPolicy(label, amounts[2] ?? '');
      policyCells.set(row, label);
      if (!policy)
        addRowIssue(row, {
          field: 'excelShipPolicy',
          column: 'M',
          reason: 'INVALID',
        });
      cells[12] = policy
        ? policy.mode === 'SHOP_PAYS'
          ? 'Người gửi'
          : 'Người nhận'
        : 'invalid';
    }
    if (
      modern &&
      typeof cells[6] === 'string' &&
      cells[6].trim() &&
      (cells[8] == null || cells[8] === '')
    ) {
      const sku = cells[6].split(' — ')[0]?.trim() ?? '';
      const price = prices.get(sku);
      cells[8] = price ?? '';
      if (!price) missingPrices.add(row);
    }
    // The policy is about buyer freight, never the carrier invoice paid by the shop.
    if (
      !hasShipPolicy &&
      modern &&
      !cells[12] &&
      amounts[2] &&
      PAYMENT_AMOUNT_PATTERN.test(amounts[2]) &&
      BigInt(amounts[2]) > 0n
    )
      cells[12] = 'Khách trả phí giao hàng';
    payments.set(row, amounts);
    cells[9] = '';
    cells[10] = amounts[4] ?? '';
    cells[11] = '0';
    // Do not turn unused template rows into orders.
    if (
      cells.slice(0, 9).every((v) => v == null || v === '') &&
      [12, 13].every((i) => !cells[i]) &&
      amounts.every((v) => !v) &&
      (!hasShipPolicy || !invalid.has(row))
    ) {
      cells[11] = '';
    }
    legacy.getRow(row).values = cells;
  }
  return readFriendlyOrders(legacy).map((source) => {
    const group = {
      ...source,
      payload: source.payload as Record<string, unknown>,
      invalidFields: [...source.invalidFields],
      issues: (source.excelRows ?? [source.row]).some((row) =>
        missingPrices.has(row),
      )
        ? ([
            { field: 'unitPrice', reason: 'MISSING_PRICE' },
          ] as OrderImportIssue[])
        : ([] as OrderImportIssue[]),
    };
    const values = payments.get(group.row) ?? [];
    const label = policyCells.get(group.row) ?? '';
    const fee = values[2] ?? '';
    const policy = hasShipPolicy ? readExcelShipPolicy(label, fee) : undefined;
    if (hasShipPolicy && !policy) {
      group.invalidFields.push('excelShipPolicy');
      if (
        !rowIssues
          .get(group.row)
          ?.some((issue) => issue.field === 'excelShipPolicy')
      )
        addRowIssue(group.row, {
          field: 'excelShipPolicy',
          column: 'M',
          reason: 'INVALID',
        });
    }
    if (policy && (policy.mode === 'CUSTOMER_FIXED') !== (fee !== ''))
      addRowIssue(group.row, {
        field: 'shippingChargeAmount',
        column: 'L',
        reason: policy.mode === 'SHOP_PAYS' ? 'FREE_SHIPPING' : 'INVALID',
      });
    for (const row of group.excelRows ?? [group.row]) {
      if (hasShipPolicy) {
        const otherLabel = policyCells.get(row);
        if (otherLabel && otherLabel !== label)
          addRowIssue(row, {
            field: 'excelShipPolicy',
            column: 'M',
            reason: 'INCONSISTENT',
          });
        (payments.get(row) ?? []).forEach((value, index) => {
          const details = EXCEL_PAYMENT_FIELDS[index];
          if (value && value !== values[index] && details)
            addRowIssue(row, { ...details, reason: 'INCONSISTENT' });
        });
        for (const issue of rowIssues.get(row) ?? []) {
          group.issues.push(issue);
          group.invalidFields.push(issue.field);
        }
      } else if (
        invalid.has(row) ||
        (payments.get(row) ?? []).some((v, i) => v && v !== values[i])
      ) {
        group.invalidFields.push('paymentBreakdown');
      }
    }
    if (!group.invalidFields.length) {
      const [
        discountAmount = '0',
        goodsPaidAmount = '0',
        shippingChargeAmount = '0',
        shippingPaidAmount = '0',
      ] = values.map((v) => v || '0');
      const p = {
        discountAmount: discountAmount,
        goodsPaidAmount: goodsPaidAmount,
        shippingChargeAmount: shippingChargeAmount,
        shippingPaidAmount: shippingPaidAmount,
      };
      const gross = (
        group.payload['items'] as { qty: number; unitPrice: string }[]
      ).reduce((s, i) => s + BigInt(i.qty) * BigInt(i.unitPrice), 0n);
      const issue = paymentIssue(
        gross,
        p,
        String(group.payload['shippingFeePayer']),
      );
      if (issue) {
        group.invalidFields.push('paymentBreakdown');
        const details =
          hasShipPolicy &&
          EXCEL_PAYMENT_FIELDS.find((entry) => entry?.field === issue.field);
        group.issues.push(
          details
            ? { ...issue, row: group.row, column: details.column }
            : issue,
        );
      }
      group.payload['paymentBreakdown'] = p;
      group.payload['codAmount'] = (
        gross -
        BigInt(p.discountAmount) -
        BigInt(p.goodsPaidAmount)
      ).toString();
      group.payload['customerShippingFee'] = (
        BigInt(p.shippingChargeAmount) - BigInt(p.shippingPaidAmount)
      ).toString();
    }
    return {
      ...group,
      invalidFields: [...new Set(group.invalidFields)],
      ...(policy ? { excelShipPolicy: policy } : {}),
    };
  });
}

/** One product per row; the connector groups equal order codes before intake. */
export async function sellerSheetTemplate(
  options: Parameters<typeof friendlyOrderTemplate>[0],
) {
  const template = await friendlyOrderTemplate(options);
  const book = new Workbook();
  await book.xlsx.load(
    Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
  );
  const old = book.getWorksheet('Don hang')!;
  const provinceValidation = old.getCell('E2').dataValidation;
  const wardValidation = (row: number) => ({
    ...old.getCell(`F${row}`).dataValidation,
  });
  const productValidation = old.getCell('G2').dataValidation;
  const sheet = book.addWorksheet('Orders', {
    views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }],
  });
  const headers = [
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
  sheet.columns = headers.map((header, i) => ({
    header,
    width: i === 16 ? 60 : i === 6 ? 40 : 25,
    hidden: i >= 17,
    style: {
      numFmt: [7, 8, 9, 10, 11, 12].includes(i) ? '#,##0' : '@',
    },
  }));
  sheet.getRow(1).font = old.getRow(1).font;
  sheet.getRow(1).fill = old.getRow(1).fill;
  sheet.getRow(1).height = 42;
  sheet.getRow(1).alignment = {
    wrapText: true,
    vertical: 'middle',
    horizontal: 'center',
  };
  for (let row = 2; row <= 101; row++) {
    sheet.getCell(row, 1).value =
      `ORCA-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
    sheet.getCell(row, 15).value = 'Không';
    sheet.getCell(row, 19).value = '2';
    sheet.getCell(row, 20).value = '3';
    sheet.getCell(row, 5).dataValidation = provinceValidation;
    sheet.getCell(row, 6).dataValidation = wardValidation(row);
    sheet.getCell(row, 7).dataValidation = productValidation;
    sheet.getCell(row, 14).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"Shop miễn phí giao hàng,Khách trả phí giao hàng"'],
    };
    sheet.getCell(row, 15).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"Không,Có"'],
    };
  }
  book.removeWorksheet(old.id);
  book.removeWorksheet(book.getWorksheet('Huong dan')!.id);
  const guide = book.addWorksheet('Huong dan');
  guide.getColumn(1).width = 115;
  guide.views = [{ showGridLines: false }];
  // This connector requires explicit line prices; workbook defaults apply only to Excel upload.
  book.getWorksheet('San pham')!.spliceColumns(2, 1);
  for (const line of [
    'Mẫu Google Sheets đã kết nối ORCA. Mỗi dòng là một sản phẩm. Các dòng có cùng Mã đơn được gom thành một đơn, tối đa 100 sản phẩm khác nhau.',
    'Đơn một sản phẩm: dùng mã có sẵn trên dòng. Đơn nhiều sản phẩm: sao chép mã ở dòng đầu vào các dòng sản phẩm tiếp theo. Giữ nguyên mã khi thử lại.',
    'Ví dụ: dòng 2 dùng DH-001, chọn Cốc, số lượng 2; dòng 3 cũng dùng DH-001, chọn Áo, số lượng 1. ORCA tạo một đơn gồm Cốc và Áo.',
    'Điền người nhận, địa chỉ và chọn sản phẩm. Giữ số điện thoại ở dạng Văn bản thuần túy để không mất số 0.',
    'Chỉ nhập người nhận, địa chỉ, giảm giá và tiền đã trả/phí giao hàng ở dòng đầu của đơn. Dòng tiếp theo chỉ điền cùng Mã đơn, Sản phẩm, Số lượng và Đơn giá; các thông tin đơn để trống.',
    'Điền hết sản phẩm trước, rồi chọn Gửi đơn = Có ở dòng đầu. Các dòng tiếp theo giữ Không. n8n đọc cả nhóm mỗi phút, gom thành một đơn và ghi kết quả lên tất cả dòng của đơn.',
    'Nhập giảm giá và tiền hàng khách đã trả ở hai cột riêng. Bỏ trống = 0. ORCA tự tính tiền hàng còn phải thu = tổng số lượng × đơn giá − giảm giá − tiền hàng đã trả.',
    'Phí giao hàng thu khách là toàn bộ phí đã thỏa thuận; phí giao hàng khách đã trả là phần đã nhận. ORCA chỉ thu phần còn lại. Chọn Shop miễn phí giao hàng thì cả hai khoản phải bằng 0.',
    'Xem Trạng thái ORCA và Thông báo. Không sửa/xóa các cột kết quả hoặc tham chiếu ẩn.',
    'Nếu cần sửa hoặc thử lại: sửa lỗi trên tất cả dòng của đơn, rồi chọn Gửi đơn = Có ở dòng đầu; giữ nguyên Mã đơn. Lỗi một dòng thì cả đơn chưa được gửi. Không cộng giảm giá hoặc đặt cọc một lần nữa ở dòng tiếp theo.',
    'Đơn đã tiếp nhận: không thêm/sửa sản phẩm hoặc xóa tham chiếu. Không sắp xếp, xóa hoặc di chuyển dòng trong khi đơn đang gửi.',
    'Mẫu này cần quản trị viên kết nối Google OAuth và workflow orca-wf02-seller-sheet trước khi gửi đơn.',
    'Sau khi mở XLSX bằng Google Sheets, kiểm tra lại danh sách chọn. Nếu tính năng dropdown phụ thuộc không được Google giữ, chọn tên trong sheet Dia chi; API vẫn kiểm tra tỉnh/phường đúng.',
  ])
    guide.addRow([line]);
  guide.eachRow((row) => {
    row.height = 60;
    row.font = { name: 'Arial', size: 11, color: { argb: 'FF172B4D' } };
    row.alignment = { wrapText: true, vertical: 'middle' };
  });
  book.views = [
    {
      x: 0,
      y: 0,
      width: 1600,
      height: 900,
      firstSheet: 0,
      activeTab: book.worksheets.indexOf(sheet),
      visibility: 'visible',
    },
  ];
  return {
    fileName: 'orca-google-sheet.xlsx',
    contentBase64: Buffer.from(await book.xlsx.writeBuffer()).toString(
      'base64',
    ),
  };
}

export async function friendlyOrderTemplate(
  options: {
    products: readonly { sku: string; name: string }[];
    locations: readonly OrderLocation[];
  },
  hasShipPolicy = false,
): Promise<{ fileName: string; contentBase64: string }> {
  const book = new Workbook();
  const sheet = book.addWorksheet('Don hang', {
    views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }],
  });
  const columns = hasShipPolicy
    ? EXCEL_SHIP_POLICY_COLUMNS
    : PAYMENT_TEMPLATE_COLUMNS;
  const policyColumn = hasShipPolicy ? 13 : 14;
  const monetaryColumns = hasShipPolicy
    ? [7, 8, 9, 10, 11, 13]
    : [7, 8, 9, 10, 11, 12, 14];
  sheet.addRow([...columns]);
  sheet.columns = columns.map((header, i) => ({
    header,
    width: i === 6 ? 45 : i === 3 ? 35 : 25,
    ...(i === columns.length - 1 ? { hidden: true } : {}),
    style: { numFmt: monetaryColumns.includes(i) ? '#,##0' : '@' },
  }));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF263B59' },
  };
  sheet.getRow(1).height = 32;
  for (let row = 2; row <= 101; row++)
    sheet.getCell(row, columns.length).value = randomUUID();
  const guide = book.addWorksheet('Huong dan');
  writeOrderGuide(guide, options.products, hasShipPolicy);
  const products = book.addWorksheet('San pham');
  products.addRow(['Sản phẩm', 'Giá bán mặc định (VND)', 'Mã SKU']);
  options.products.forEach((p) =>
    products.addRow([`${p.sku} — ${p.name}`, null, p.sku]),
  );
  products.getColumn(1).width = 65;
  if (options.products.length)
    book.definedNames.add(
      `'San pham'!$A$2:$A$${options.products.length + 1}`,
      'ORCA_Products',
    );
  const addresses = book.addWorksheet('Dia chi');
  addresses.addRow(['Tỉnh/Thành phố', 'Mã tỉnh (tự động)']);
  const provinces = options.locations.filter((l) => l.type === 'PROVINCE');
  provinces.forEach((p) => addresses.addRow([p.name, p.code]));
  addresses.getColumn(1).width = 32;
  addresses.getColumn(2).width = 22;
  if (provinces.length)
    book.definedNames.add(
      `'Dia chi'!$A$2:$A$${provinces.length + 1}`,
      'ORCA_Provinces',
    );
  provinces.forEach((province, index) => {
    const column = index + 3;
    const wards = options.locations.filter(
      (l) => l.type === 'WARD' && l.parentCode === province.code,
    );
    addresses.getCell(1, column).value = province.name;
    wards.forEach((w, i) => (addresses.getCell(i + 2, column).value = w.name));
    addresses.getColumn(column).width = 30;
    if (wards.length)
      book.definedNames.add(
        `'Dia chi'!$${addresses.getColumn(column).letter}$2:$${addresses.getColumn(column).letter}$${wards.length + 1}`,
        `P_${province.code}`,
      );
  });
  for (let row = 2; row <= 101; row++) {
    if (provinces.length)
      sheet.getCell(row, 5).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['ORCA_Provinces'],
        showErrorMessage: true,
        errorTitle: 'Chọn tỉnh/thành phố',
        error: 'Chọn tên trong danh sách.',
      };
    if (provinces.length)
      sheet.getCell(row, 6).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [
          `INDIRECT("P_"&VLOOKUP(E${row},'Dia chi'!$A$2:$B$${provinces.length + 1},2,FALSE))`,
        ],
        showErrorMessage: true,
        errorTitle: 'Chọn phường/xã',
        error: 'Chọn tỉnh trước, rồi chọn phường/xã thuộc tỉnh.',
      };
    if (options.products.length)
      sheet.getCell(row, 7).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['ORCA_Products'],
        showErrorMessage: false,
        errorTitle: 'Chọn sản phẩm',
        error: 'Chọn sản phẩm trong danh mục của bạn.',
      };
    sheet.getCell(row, policyColumn).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [
        hasShipPolicy
          ? `"${Object.values(EXCEL_SHIP_POLICY_LABELS).join(',')}"`
          : '"Shop miễn phí giao hàng,Khách trả phí giao hàng"',
      ],
      showErrorMessage: true,
      error: hasShipPolicy
        ? 'Chọn một chính sách phí ship ở dòng đầu mỗi mã đơn.'
        : 'Chọn shop miễn phí hoặc khách trả phí giao hàng.',
    };
  }
  styleOrderTemplate(book, hasShipPolicy);
  writeOrderTotals(book, hasShipPolicy);
  return {
    fileName: 'orca-orders.xlsx',
    contentBase64: Buffer.from(await book.xlsx.writeBuffer()).toString(
      'base64',
    ),
  };
}
