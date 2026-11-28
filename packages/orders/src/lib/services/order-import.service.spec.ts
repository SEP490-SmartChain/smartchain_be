import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { Workbook } from 'exceljs';
import { ApplicationError } from '@orca/shared';
import type { CatalogService, OrderLocationsService } from '@orca/catalog';
import {
  EXCEL_SHIP_POLICY_COLUMNS,
  FRIENDLY_ORDER_COLUMNS,
  friendlyOrderTemplate,
} from '../domain/friendly-order-workbook';
import { EXCEL_SHIP_POLICY_LABELS } from '../domain/excel-ship-policy-labels';
import {
  ORDER_IMPORT_COLUMNS,
  readOrderWorkbook,
} from '../domain/order-workbook';
import { OrderImportService } from './order-import.service';
import type { OrdersService } from './orders.service';

const productId = randomUUID();
const context = {
  actorScope: 'TENANT',
  tenantId: randomUUID(),
  sellerUserId: randomUUID(),
  action: 'orders.create',
} as const;
const payload = {
  externalOrderCode: 'test-1',
  sourceChannel: 'excel',
  recipientName: 'Test receiver',
  recipientPhone: '0900000000',
  recipientAddress: 'Test address',
  toProvinceCode: '01',
  toWardCode: '00001',
  codAmount: '100000',
  declaredValue: '100000',
  customerShippingFee: '0',
  shippingFeePayer: 'SENDER',
  items: JSON.stringify([{ productId, qty: 1, unitPrice: '100000' }]),
};
async function workbook(
  rows: Record<string, unknown>[],
  configure?: (book: Workbook) => void,
): Promise<Buffer> {
  const book = new Workbook();
  const sheet = book.addWorksheet('Orders');
  sheet.addRow([...ORDER_IMPORT_COLUMNS]);
  rows.forEach((row) =>
    sheet.addRow(ORDER_IMPORT_COLUMNS.map((name) => row[name])),
  );
  configure?.(book);
  return Buffer.from(await book.xlsx.writeBuffer());
}
describe('Excel intake through the shared pipeline', () => {
  const orders = { ingest: jest.fn(), findReplay: jest.fn() };
  const catalog = {
    resolveOrderSkus: jest.fn(),
    orderTemplateProducts: jest.fn(),
  };
  const directory = { list: jest.fn() };
  const service = new OrderImportService(
    orders as unknown as OrdersService,
    catalog as unknown as CatalogService,
    directory as unknown as OrderLocationsService,
  );
  beforeEach(() => {
    jest.resetAllMocks();
    orders.findReplay.mockResolvedValue(null);
    catalog.resolveOrderSkus.mockResolvedValue([
      { sku: 'AO-001', id: productId },
    ]);
    catalog.orderTemplateProducts.mockResolvedValue([
      { sku: 'AO-001', name: 'Áo mẫu' },
    ]);
    directory.list.mockResolvedValue([
      {
        code: '01',
        name: 'Thành phố Hà Nội',
        type: 'PROVINCE',
        parentCode: null,
      },
      { code: '00001', name: 'Phường Ba Đình', type: 'WARD', parentCode: '01' },
    ]);
    orders.ingest.mockResolvedValue({
      orderId: randomUUID(),
      status: 'RECEIVED',
    });
  });
  it('identifies existing orders in preview and confirmation without presenting them as new', async () => {
    const orderId = randomUUID();
    const bytes = await workbook([{ ...payload, rowId: 'existing-1' }]);
    orders.findReplay.mockResolvedValue({
      orderId,
      status: 'RECEIVED',
      replayed: true,
    });
    expect(await service.import(context, bytes, true)).toMatchObject({
      ready: 0,
      accepted: 1,
      items: [{ status: 'ACCEPTED', existing: true, orderId }],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
    orders.ingest.mockResolvedValue({
      orderId,
      status: 'RECEIVED',
      replayed: true,
    });
    expect(await service.import(context, bytes)).toMatchObject({
      items: [{ existing: true, orderId }],
    });
  });
  it('resolves human SKU codes before ingest and preserves the same payload/key as legacy UUID workbooks', async () => {
    const skuFile = await workbook([
      {
        ...payload,
        rowId: 'sku-1',
        items: JSON.stringify([
          { sku: ' AO-001 ', qty: 1, unitPrice: '100000' },
        ]),
      },
    ]);
    const uuidFile = await workbook([{ ...payload, rowId: 'sku-1' }]);
    expect(await service.import(context, skuFile)).toMatchObject({
      accepted: 1,
      rejected: 0,
    });
    expect(catalog.resolveOrderSkus).toHaveBeenCalledWith(context, ['AO-001']);
    const skuCall = orders.ingest.mock.calls[0];
    await service.import(context, uuidFile);
    expect(orders.ingest.mock.calls[1]).toEqual(skuCall);
  });
  it('rejects unknown SKUs, forged item fields, duplicate resolved products and malformed SKU values per row', async () => {
    catalog.resolveOrderSkus.mockResolvedValueOnce([]);
    const bytes = await workbook([
      {
        ...payload,
        rowId: 'unknown',
        items: JSON.stringify([{ sku: 'FOREIGN-SKU', qty: 1, unitPrice: '0' }]),
      },
      {
        ...payload,
        rowId: 'both',
        items: JSON.stringify([
          { sku: 'AO-001', productId, qty: 1, unitPrice: '0' },
        ]),
      },
      {
        ...payload,
        rowId: 'tenant',
        items: JSON.stringify([
          { sku: 'AO-001', tenantId: randomUUID(), qty: 1, unitPrice: '0' },
        ]),
      },
      {
        ...payload,
        rowId: 'blank',
        items: JSON.stringify([{ sku: ' ', qty: 1, unitPrice: '0' }]),
      },
      {
        ...payload,
        rowId: 'number',
        items: JSON.stringify([{ sku: 123, qty: 1, unitPrice: '0' }]),
      },
      {
        ...payload,
        rowId: 'duplicate',
        items: JSON.stringify([
          { sku: 'AO-001', qty: 1, unitPrice: '0' },
          { productId, qty: 1, unitPrice: '0' },
        ]),
      },
    ]);
    const result = await service.import(context, bytes);
    expect(result).toMatchObject({ accepted: 0, rejected: 6 });
    expect(result.items[0]).toMatchObject({
      code: 'ORDERS.INVALID_PRODUCT',
      fields: ['items'],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
    expect(catalog.resolveOrderSkus).toHaveBeenCalledTimes(2);
  });
  it('resolves several distinct SKU codes in one lookup and retains exact prices and quantities', async () => {
    const secondId = randomUUID();
    catalog.resolveOrderSkus.mockResolvedValue([
      { sku: 'AO-001', id: productId },
      { sku: 'AO-002', id: secondId },
    ]);
    const bytes = await workbook([
      {
        ...payload,
        rowId: 'multi',
        items: JSON.stringify([
          { sku: 'AO-001', qty: 2, unitPrice: '100000' },
          { sku: 'AO-002', qty: 3, unitPrice: '25000' },
        ]),
      },
    ]);
    expect(await service.import(context, bytes)).toMatchObject({ accepted: 1 });
    expect(orders.ingest.mock.calls[0][2].items).toEqual([
      { productId, qty: 2, unitPrice: '100000' },
      { productId: secondId, qty: 3, unitPrice: '25000' },
    ]);
  });
  it('accepts 50 rows and preserves phone, address codes, VND and stable keys on reimport', async () => {
    const bytes = await workbook(
      Array.from({ length: 50 }, (_, index) => ({
        ...payload,
        rowId: `sample-${index}`,
        externalOrderCode: `sample-${index}`,
      })),
    );
    expect(await service.import(context, bytes)).toMatchObject({
      accepted: 50,
      rejected: 0,
    });
    const keys = orders.ingest.mock.calls.map((call) => call[1]);
    expect(orders.ingest.mock.calls[0][2]).toMatchObject({
      recipientPhone: '0900000000',
      toWardCode: '00001',
      codAmount: '100000',
    });
    await service.import(context, bytes);
    expect(orders.ingest.mock.calls.slice(50).map((call) => call[1])).toEqual(
      keys,
    );
    expect(new Set(keys).size).toBe(50);
  });
  it('reports invalid row schema, duplicate references and formulas without ingesting them', async () => {
    const bytes = await workbook([
      { ...payload, rowId: 'valid' },
      { ...payload, rowId: 'valid' },
      { ...payload, rowId: 'invalid-phone', recipientPhone: 900000000 },
      {
        ...payload,
        rowId: 'formula',
        codAmount: { formula: '1+1', result: 2 },
      },
      {
        ...payload,
        rowId: 'bad-qty',
        items: JSON.stringify([{ productId, qty: 0, unitPrice: '0' }]),
      },
    ]);
    const result = await service.import(context, bytes);
    expect(result).toMatchObject({ accepted: 1, rejected: 4 });
    expect(orders.ingest).toHaveBeenCalledTimes(1);
    expect(result.items[1]?.fields).toContain('rowId');
    expect(result.items[2]?.fields).toContain('recipientPhone');
    expect(result.items[3]?.fields).toContain('codAmount');
  });
  it('returns expected per-row conflicts but stops on transient persistence failures for safe retry', async () => {
    const bytes = await workbook([{ ...payload, rowId: 'row-1' }]);
    orders.ingest.mockRejectedValueOnce(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'ORDERS.IDEMPOTENCY_CONFLICT',
        message: 'Conflict',
      }),
    );
    expect(await service.import(context, bytes)).toMatchObject({
      accepted: 0,
      rejected: 1,
      items: [{ code: 'ORDERS.IDEMPOTENCY_CONFLICT' }],
    });
    orders.ingest.mockRejectedValueOnce(new Error('Database unavailable'));
    await expect(service.import(context, bytes)).rejects.toThrow(
      'Database unavailable',
    );
  });
  it('rejects oversized, malformed, empty, wrong-template and multi-sheet files before persistence', async () => {
    for (const bytes of [
      Buffer.alloc(1024 * 1024 + 1),
      Buffer.from('not-xlsx'),
      await workbook([]),
      await workbook([{ ...payload, rowId: 'x' }], (book) => {
        book.addWorksheet('Extra');
      }),
      await workbook([{ ...payload, rowId: 'x' }], (book) => {
        const sheet = book.getWorksheet('Orders');
        if (sheet) sheet.getRow(1).getCell(1).value = 'wrong';
      }),
    ]) {
      await expect(readOrderWorkbook(bytes)).rejects.toBeInstanceOf(
        ApplicationError,
      );
    }
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('provides a seller sheet with generated codes and plain product columns instead of JSON', async () => {
    const template = await service.template(context, true, true);
    expect(template.fileName).toBe('orca-google-sheet.xlsx');
    const book = new Workbook();
    await book.xlsx.load(
      Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
    );
    const sheet = book.getWorksheet('Orders')!;
    expect(sheet.getCell('A2').value).toMatch(/^ORCA-[A-F0-9]{12}$/);
    expect(sheet.getCell('C1').value).toBe('Số điện thoại');
    expect(sheet.getColumn(3).numFmt).toBe('@');
    expect(sheet.getCell('O2').value).toBe('Không');
    expect(sheet.getCell('G2').dataValidation.formulae).toEqual([
      'ORCA_Products',
    ]);
    expect(sheet.getColumn(18).hidden).toBe(true);
    expect(sheet.getColumn(20).hidden).toBe(true);
    expect(sheet.getCell('T2').value).toBe('3');
    expect(sheet.getCell('S2').value).toBe('2');
    expect(book.views[0]?.activeTab).toBe(book.worksheets.indexOf(sheet));
    expect(sheet.getCell('J1').value).toBe('Giảm giá đơn (VND)');
    expect(sheet.getRow(1).values).not.toContain('Sản phẩm 2');
    expect(sheet.getRow(1).values).not.toContain('Sản phẩm 3');
    expect(book.getWorksheet('Huong dan')?.getCell('A1').text).toContain(
      'Google Sheets đã kết nối ORCA',
    );
    expect(book.getWorksheet('San pham')?.getCell('B1').value).not.toBe(
      'Giá bán mặc định (VND)',
    );
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('round trips the downloadable template with text-formatted columns', async () => {
    const template = await service.template(context, false, true);
    const book = new Workbook();
    await book.xlsx.load(
      Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
    );
    expect(book.getWorksheet('Don hang')?.getRow(1).getCell(1).value).toBe(
      EXCEL_SHIP_POLICY_COLUMNS[0],
    );
    expect(book.getWorksheet('Don hang')?.getColumn(3).numFmt).toBe('@');
    const inputSheet = book.getWorksheet('Don hang')!;
    expect(inputSheet.columns.filter((column) => !column.hidden)).toHaveLength(
      16,
    );
    for (const col of [14, 15]) {
      expect(inputSheet.getColumn(col).hidden).toBe(true);
      expect(inputSheet.getColumn(col).outlineLevel).toBe(1);
    }
    expect(inputSheet.getColumn(16).hidden).toBe(true);
    expect(inputSheet.getColumn(16).outlineLevel).toBe(0);
    expect(inputSheet.getColumn(13).hidden).toBe(false);
    expect(inputSheet.getCell('M2').dataValidation.formulae).toEqual([
      `"${Object.values(EXCEL_SHIP_POLICY_LABELS).join(',')}"`,
    ]);
    expect(inputSheet.getRow(1).values).not.toContain(
      'Phí giao hàng khách đã trả (VND)',
    );
    expect(inputSheet.getCell('S2').formula).toContain(
      'VND + phí ship chờ tính',
    );
    expect(
      book.getWorksheet('Don hang')?.getCell('G2').dataValidation.formulae,
    ).toEqual(['ORCA_Products']);
    expect(book.getWorksheet('San pham')?.getCell('A2').value).toBe(
      'AO-001 — Áo mẫu',
    );
    expect(book.getWorksheet('San pham')?.getCell('B2').value).toBeNull();
    expect(book.getWorksheet('Huong dan')?.getCell('A4').value).toBe(
      'SHOP-001',
    );
    expect(book.getWorksheet('Huong dan')?.getCell('A5').value).toBe(
      'SHOP-001',
    );
    expect(book.getWorksheet('Huong dan')?.getCell('A6').value).toBe(
      'SHOP-002',
    );
    expect(book.getWorksheet('Huong dan')?.getCell('B4').value).toBe('AO-001');
    expect(
      book.getWorksheet('San pham')?.getCell('B2').dataValidation,
    ).toMatchObject({
      type: 'whole',
      formulae: [0, 999999999999],
      errorStyle: 'stop',
    });
    expect(
      book.getWorksheet('Don hang')?.getCell('H2').dataValidation,
    ).toMatchObject({
      type: 'whole',
      formulae: [1, 1000000],
    });
    expect(
      book.getWorksheet('Don hang')?.getCell('C2').dataValidation.type,
    ).toBe('custom');
    expect(book.getWorksheet('Don hang')?.getCell('I2').numFmt).toBe('#,##0');
    expect(
      book.getWorksheet('Don hang')?.getCell('F2').dataValidation.formulae?.[0],
    ).toContain('VLOOKUP(E2');
    await expect(
      readOrderWorkbook(Buffer.from(template.contentBase64, 'base64')),
    ).rejects.toMatchObject({ code: 'ORDERS.EMPTY_WORKBOOK' });
  });

  it('previews three shipping policies in one detailed file and applies the whole fixed fee once per order', async () => {
    const secondProduct = randomUUID();
    catalog.resolveOrderSkus.mockResolvedValue([
      { sku: 'AO-001', id: productId },
      { sku: 'AO-002', id: secondProduct },
    ]);
    const book = new Workbook();
    const sheet = book.addWorksheet('Don hang');
    sheet.addRow(EXCEL_SHIP_POLICY_COLUMNS);
    for (const [mode, label] of Object.entries(EXCEL_SHIP_POLICY_LABELS)) {
      sheet.addRow([
        mode,
        'Khách mẫu',
        '0900000001',
        '12 Đường Mẫu',
        'Hà Nội',
        'Ba Đình',
        'AO-001',
        1,
        150000,
        10000,
        20000,
        mode === 'CUSTOMER_FIXED' ? 20000 : null,
        label,
      ]);
      sheet.addRow([mode, null, null, null, null, null, 'AO-002', 1, 80000]);
    }
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    const preview = await service.import(context, bytes, true);
    expect(preview).toMatchObject({ ready: 3, accepted: 0, rejected: 0 });
    expect(preview.items).toMatchObject([
      {
        goodsDueVnd: '200000',
        finalOrderCodVnd: '200000',
        excelRows: [2, 3],
        excelShipPolicy: { mode: 'SHOP_PAYS' },
      },
      {
        goodsDueVnd: '200000',
        finalOrderCodVnd: '220000',
        excelRows: [4, 5],
        excelShipPolicy: { mode: 'CUSTOMER_FIXED', agreedFeeVnd: '20000' },
      },
      {
        goodsDueVnd: '200000',
        finalOrderCodVnd: null,
        excelRows: [6, 7],
        excelShipPolicy: { mode: 'CUSTOMER_CARRIER_QUOTE' },
      },
    ]);
    expect(orders.ingest).not.toHaveBeenCalled();
    const imported = await service.import(context, bytes);
    expect(imported).toMatchObject({ accepted: 3, rejected: 0 });
    expect(orders.ingest.mock.calls.map((call) => call[2])).toMatchObject([
      {
        codAmount: '200000',
        customerShippingFee: '0',
        shippingFeePayer: 'SENDER',
      },
      {
        codAmount: '200000',
        customerShippingFee: '20000',
        shippingFeePayer: 'RECIPIENT',
      },
      {
        codAmount: '200000',
        customerShippingFee: '0',
        shippingFeePayer: 'RECIPIENT',
        excelShipPolicy: { mode: 'CUSTOMER_CARRIER_QUOTE' },
      },
    ]);
  });

  it('locates missing, conflicting and invalid amounts by original Excel row and column while previewing valid orders', async () => {
    const book = new Workbook();
    const sheet = book.addWorksheet('Don hang');
    sheet.addRow(EXCEL_SHIP_POLICY_COLUMNS);
    const addOrder = (
      code: string,
      fee: number | null,
      policy: string | null,
      paid = 0,
    ) =>
      sheet.addRow([
        code,
        'Khách mẫu',
        '0900000001',
        '12 Đường Mẫu',
        'Hà Nội',
        'Ba Đình',
        'AO-001',
        1,
        200000,
        0,
        paid,
        fee,
        policy,
      ]);
    addOrder('BLANK', null, null);
    addOrder('CONFLICT', 20000, EXCEL_SHIP_POLICY_LABELS.CUSTOMER_FIXED);
    sheet.addRow([
      'CONFLICT',
      null,
      null,
      null,
      null,
      null,
      'AO-002',
      1,
      50000,
      null,
      null,
      30000,
      EXCEL_SHIP_POLICY_LABELS.CUSTOMER_CARRIER_QUOTE,
    ]);
    addOrder('NEGATIVE', -1, EXCEL_SHIP_POLICY_LABELS.CUSTOMER_FIXED);
    addOrder('FRACTION', 0.5, EXCEL_SHIP_POLICY_LABELS.CUSTOMER_FIXED);
    addOrder(
      'AUTO-WITH-FEE',
      0,
      EXCEL_SHIP_POLICY_LABELS.CUSTOMER_CARRIER_QUOTE,
    );
    addOrder(
      'PAID',
      null,
      EXCEL_SHIP_POLICY_LABELS.CUSTOMER_CARRIER_QUOTE,
      200000,
    );
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    const result = await service.import(context, bytes, true);
    expect(result).toMatchObject({ ready: 1, rejected: 5 });
    expect(result.items).toMatchObject([
      {
        externalOrderCode: 'BLANK',
        issues: expect.arrayContaining([
          { field: 'excelShipPolicy', reason: 'INVALID', row: 2, column: 'M' },
        ]),
      },
      {
        externalOrderCode: 'CONFLICT',
        issues: expect.arrayContaining([
          {
            field: 'excelShipPolicy',
            reason: 'INCONSISTENT',
            row: 4,
            column: 'M',
          },
          {
            field: 'shippingChargeAmount',
            reason: 'INCONSISTENT',
            row: 4,
            column: 'L',
          },
        ]),
      },
      {
        externalOrderCode: 'NEGATIVE',
        issues: expect.arrayContaining([
          {
            field: 'shippingChargeAmount',
            reason: 'MONEY',
            row: 5,
            column: 'L',
          },
        ]),
      },
      {
        externalOrderCode: 'FRACTION',
        issues: expect.arrayContaining([
          {
            field: 'shippingChargeAmount',
            reason: 'MONEY',
            row: 6,
            column: 'L',
          },
        ]),
      },
      {
        externalOrderCode: 'AUTO-WITH-FEE',
        issues: expect.arrayContaining([
          {
            field: 'shippingChargeAmount',
            reason: 'INVALID',
            row: 7,
            column: 'L',
          },
        ]),
      },
      { externalOrderCode: 'PAID', goodsDueVnd: '0', finalOrderCodVnd: null },
    ]);
    expect(orders.ingest).not.toHaveBeenCalled();
  });

  it('exports worksheet properties in the OOXML sequence accepted by native Excel', async () => {
    const template = await service.template(context, false, true);
    const bytes = Buffer.from(template.contentBase64, 'base64');
    const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    let offset = bytes.readUInt32LE(end + 16);
    let xml = '';
    for (let index = 0; index < bytes.readUInt16LE(end + 10); index++) {
      const nameLength = bytes.readUInt16LE(offset + 28);
      const name = bytes.toString(
        'utf8',
        offset + 46,
        offset + 46 + nameLength,
      );
      if (name === 'xl/worksheets/sheet1.xml') {
        const local = bytes.readUInt32LE(offset + 42);
        const start =
          local +
          30 +
          bytes.readUInt16LE(local + 26) +
          bytes.readUInt16LE(local + 28);
        const content = bytes.subarray(
          start,
          start + bytes.readUInt32LE(offset + 20),
        );
        xml = (
          bytes.readUInt16LE(offset + 10) === 8
            ? inflateRawSync(content)
            : content
        ).toString('utf8');
        break;
      }
      offset +=
        46 +
        nameLength +
        bytes.readUInt16LE(offset + 30) +
        bytes.readUInt16LE(offset + 32);
    }
    const properties = xml.match(/<sheetPr\b[^>]*>([\s\S]*?)<\/sheetPr>/)?.[1];
    expect(properties).toBeDefined();
    const children = [
      ...(properties ?? '').matchAll(/<(tabColor|outlinePr|pageSetUpPr)\b/g),
    ].map((match) => match[1]);
    // ISO/IEC 29500 CT_SheetPr: tabColor, outlinePr, then pageSetUpPr.
    // ExcelJS round-trip parsing alone accepts the wrong order and misses this defect.
    expect(children).toEqual(
      ['tabColor', 'outlinePr', 'pageSetUpPr'].filter((name) =>
        children.includes(name),
      ),
    );
    expect(xml).toContain('<sheetData>');
    expect(xml).toContain('r="A1"');
    // The direct ExcelJS download must identify this newer function in OOXML.
    // An Artifact Tool re-export repairs it, masking failure in the raw download.
    expect(xml).toContain('_xlfn.ISFORMULA(');
    expect(xml.replaceAll('_xlfn.ISFORMULA(', '')).not.toContain('ISFORMULA(');
  });

  async function pricedTemplate() {
    const template = await friendlyOrderTemplate({
      products: await catalog.orderTemplateProducts(context),
      locations: await directory.list(context),
    });
    const book = new Workbook();
    await book.xlsx.load(
      Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
    );
    const sheet = book.getWorksheet('Don hang')!;
    const values = [
      'PRICE-TEST',
      'Khách mẫu',
      '0900000001',
      '1 Đường Mẫu',
      'Hà Nội',
      'Ba Đình',
      'AO-001',
      2,
      null,
      10000,
      100000,
      30000,
      10000,
    ];
    values.forEach((value, index) => {
      sheet.getCell(2, index + 1).value = value;
    });
    return {
      book,
      sheet,
      prices: book.getWorksheet('San pham')!,
      bytes: async () => Buffer.from(await book.xlsx.writeBuffer()),
    };
  }
  it('uses seller workbook prices, prioritizes a line override and infers customer freight without changing catalogs', async () => {
    const file = await pricedTemplate();
    file.prices.getCell('B2').value = 200000;
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({ ready: 1, rejected: 0 });
    expect(orders.findReplay.mock.calls[0][2]).toMatchObject({
      items: [{ productId, qty: 2, unitPrice: '200000' }],
      codAmount: '290000',
      customerShippingFee: '20000',
      shippingFeePayer: 'RECIPIENT',
    });
    expect(orders.ingest).not.toHaveBeenCalled();
    file.sheet.getCell('I2').value = 190000;
    expect(await service.import(context, await file.bytes())).toMatchObject({
      accepted: 1,
      rejected: 0,
    });
    expect(orders.ingest.mock.calls[0][2]).toMatchObject({
      items: [{ unitPrice: '190000' }],
      codAmount: '270000',
    });
  });
  it('still accepts previous display labels with SKU prices and inferred freight', async () => {
    const file = await pricedTemplate();
    file.sheet.getCell('A1').value =
      'Mã đơn (dùng chung cho đơn nhiều sản phẩm)';
    file.sheet.getCell('K1').value = 'Tiền hàng đã thanh toán/đặt cọc (VND)';
    file.sheet.getCell('L1').value = 'Tổng phí giao hàng thỏa thuận (VND)';
    file.prices.getCell('B2').value = 200000;
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({
      ready: 1,
      rejected: 0,
    });
    expect(orders.findReplay.mock.calls[0][2]).toMatchObject({
      items: [{ productId, qty: 2, unitPrice: '200000' }],
      codAmount: '290000',
      customerShippingFee: '20000',
      shippingFeePayer: 'RECIPIENT',
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('recomputes acceptance from inputs and ignores edited or stale Excel calculation cells', async () => {
    const file = await pricedTemplate();
    file.prices.getCell('B2').value = 200000;
    expect(file.sheet.getCell('R2').formula).toContain('SUMPRODUCT');
    expect(file.sheet.getCell('T2').formula).toContain('R2-S2');
    file.sheet.getCell('R2').value = 1;
    file.sheet.getCell('S2').value = 999999;
    file.sheet.getCell('T2').value = { formula: '1+1', result: 2 };
    file.sheet.getCell('U2').value = 0;
    file.sheet.getCell('V2').value = 0;
    file.sheet.getCell('W2').value = 0;
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({ ready: 1, rejected: 0 });
    expect(orders.findReplay.mock.calls[0][2]).toMatchObject({
      items: [{ productId, qty: 2, unitPrice: '200000' }],
      codAmount: '290000',
      customerShippingFee: '20000',
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('keeps older 17-column templates valid and rejects unrecognized extra columns', async () => {
    const file = await pricedTemplate();
    file.prices.getCell('B2').value = 200000;
    file.sheet.spliceColumns(18, 6);
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({ ready: 1, rejected: 0 });
    file.sheet.getCell('R1').value = 'Unrecognized input';
    await expect(
      service.import(context, await file.bytes(), true),
    ).rejects.toMatchObject({ code: 'ORDERS.INVALID_WORKBOOK' });
  });
  it('reports missing price and invalid quantity together instead of silently accepting free goods', async () => {
    const file = await pricedTemplate();
    file.sheet.getCell('H2').value = 0;
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({
      rejected: 1,
      ready: 0,
      items: [
        {
          issues: expect.arrayContaining([
            { field: 'unitPrice', reason: 'MISSING_PRICE' },
            { field: 'qty', reason: 'QUANTITY' },
          ]),
        },
      ],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it.each(['formula', 'duplicate', 'negative'])(
    'refuses ambiguous or unsafe %s default prices',
    async (kind) => {
      const file = await pricedTemplate();
      file.prices.getCell('B2').value =
        kind === 'formula'
          ? { formula: '200000', result: 200000 }
          : kind === 'negative'
            ? -1
            : 200000;
      if (kind === 'duplicate')
        file.prices.addRow(['AO-001 — Duplicate', 200001]);
      expect(
        await service.import(context, await file.bytes(), true),
      ).toMatchObject({ rejected: 1, ready: 0 });
      expect(orders.ingest).not.toHaveBeenCalled();
    },
  );
  it('accepts an explicit zero price and still checks that the SKU belongs to the seller', async () => {
    const file = await pricedTemplate();
    file.prices.getCell('B2').value = 0;
    for (const col of ['J', 'K', 'L', 'M'])
      file.sheet.getCell(`${col}2`).value = null;
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({ ready: 1, rejected: 0 });
    expect(orders.findReplay.mock.calls[0][2]).toMatchObject({
      items: [{ unitPrice: '0' }],
      codAmount: '0',
    });
    catalog.resolveOrderSkus.mockResolvedValueOnce([]);
    expect(
      await service.import(context, await file.bytes(), true),
    ).toMatchObject({
      rejected: 1,
      items: [{ code: 'ORDERS.INVALID_PRODUCT' }],
    });
  });
  async function friendly(rows: unknown[][]): Promise<Buffer> {
    const book = new Workbook();
    const sheet = book.addWorksheet('Don hang');
    sheet.addRow([...FRIENDLY_ORDER_COLUMNS]);
    rows.forEach((row) => sheet.addRow(row));
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  const customer: unknown[] = [
    '',
    'Khách mẫu',
    '0900000001',
    '1 Đường Mẫu',
    'Hà Nội',
    'Ba Đình',
    'AO-001 — Áo mẫu',
    2,
    100000,
    '',
    '',
    '',
    '',
    '',
    productId,
  ];
  it('imports ordinary seller cells, generates a stable code and resolves address names without JSON or user IDs', async () => {
    const bytes = await friendly([customer]);
    const first = await service.import(context, bytes);
    expect(first).toMatchObject({ accepted: 1, rejected: 0 });
    expect(orders.ingest.mock.calls[0][2]).toMatchObject({
      recipientPhone: '0900000001',
      toProvinceCode: '01',
      toWardCode: '00001',
      declaredValue: '200000',
      codAmount: '200000',
      items: [{ productId, qty: 2, unitPrice: '100000' }],
    });
    const call = orders.ingest.mock.calls[0];
    await service.import(context, bytes);
    expect(orders.ingest.mock.calls[1]).toEqual(call);
    expect(first.items[0]?.externalOrderCode).toMatch(/^ORCA-/);
  });
  it('preserves explicit prepaid zero and old template blank COD while separating customer freight', async () => {
    const prepaid = [...customer];
    prepaid[9] = 0;
    prepaid[11] = 30000;
    prepaid[12] = 'Khách trả phí giao hàng';
    await service.import(context, await friendly([prepaid]));
    expect(orders.ingest.mock.calls[0][2]).toMatchObject({
      codAmount: '0',
      customerShippingFee: '30000',
      shippingFeePayer: 'RECIPIENT',
    });
    const book = new Workbook();
    const sheet = book.addWorksheet('Don hang');
    sheet.addRow([...FRIENDLY_ORDER_COLUMNS]);
    sheet.getCell('J1').value = 'Tiền thu hộ (VND)';
    sheet.getCell('L1').value = 'Phí giao hàng thu khách (VND)';
    sheet.addRow(customer);
    const oldRows = await readOrderWorkbook(
      Buffer.from(await book.xlsx.writeBuffer()),
    );
    expect(oldRows[0]?.payload).toMatchObject({
      codAmount: '0',
      declaredValue: '200000',
    });
  });
  it('rejects oversized totals during preview without creating an order', async () => {
    const oversized = [...customer];
    oversized[8] = '999999999999';
    oversized[9] = '0';
    oversized[10] = '0';
    const result = await service.import(
      context,
      await friendly([oversized]),
      true,
    );
    expect(result).toMatchObject({
      ready: 0,
      rejected: 1,
      items: [{ code: 'ORDERS.AMOUNT_OUT_OF_RANGE', status: 'REJECTED' }],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('previews an exact accented ward but rejects ambiguous accentless ward names', async () => {
    directory.list.mockResolvedValue([
      {
        code: '51',
        name: 'Tỉnh Quảng Ngãi',
        type: 'PROVINCE',
        parentCode: null,
      },
      { code: '21289', name: 'Xã Sơn Hà', type: 'WARD', parentCode: '51' },
      { code: '21292', name: 'Xã Sơn Hạ', type: 'WARD', parentCode: '51' },
    ]);
    const exact = [...customer];
    exact[4] = 'Quảng Ngãi';
    exact[5] = 'Xã Sơn Hạ';
    expect(
      await service.import(context, await friendly([exact]), true),
    ).toMatchObject({ ready: 1, rejected: 0 });
    exact[5] = 'son ha';
    expect(
      await service.import(context, await friendly([exact]), true),
    ).toMatchObject({
      ready: 0,
      rejected: 1,
      items: [{ code: 'ORDERS.INVALID_ADDRESS' }],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('previews without persistence and creates a grouped order atomically only on confirmation', async () => {
    const secondId = randomUUID();
    catalog.resolveOrderSkus.mockResolvedValue([
      { sku: 'AO-001', id: productId },
      { sku: 'AO-002', id: secondId },
    ]);
    const bytes = await friendly([
      ['SHOP-1', ...customer.slice(1)],
      ['SHOP-1', '', '', '', '', '', 'AO-002', 1, 50000],
    ]);
    expect(await service.import(context, bytes, true)).toMatchObject({
      accepted: 0,
      ready: 1,
      rejected: 0,
      items: [
        { status: 'READY', excelRows: [2, 3], externalOrderCode: 'SHOP-1' },
      ],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
    expect(await service.import(context, bytes)).toMatchObject({
      accepted: 1,
      rejected: 0,
    });
    expect(orders.ingest.mock.calls[0][2]).toMatchObject({
      externalOrderCode: 'SHOP-1',
      declaredValue: '250000',
      items: [
        { productId, qty: 2, unitPrice: '100000' },
        { productId: secondId, qty: 1, unitPrice: '50000' },
      ],
    });
  });
  it('rejects the entire group when a later item is invalid or recipient data conflicts', async () => {
    const bytes = await friendly([
      ['SHOP-1', ...customer.slice(1)],
      ['SHOP-1', 'Different receiver', '', '', '', '', 'AO-001', 0, 50000],
    ]);
    expect(await service.import(context, bytes)).toMatchObject({
      accepted: 0,
      rejected: 1,
      items: [{ fields: expect.arrayContaining(['recipientName', 'qty']) }],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
  it('requires an unambiguous ward within its province and rejects spreadsheet formulas and numeric phone cells', async () => {
    const badWard = [...customer];
    badWard[5] = 'Unknown ward';
    expect(
      await service.import(context, await friendly([badWard])),
    ).toMatchObject({
      rejected: 1,
      items: [{ code: 'ORDERS.INVALID_ADDRESS' }],
    });
    const formula = [...customer];
    formula[8] = { formula: '1+1', result: 2 };
    expect(
      await service.import(context, await friendly([formula])),
    ).toMatchObject({
      rejected: 1,
      items: [{ fields: expect.arrayContaining(['unitPrice']) }],
    });
    const numeric = [...customer];
    numeric[2] = 900000001;
    expect(
      await service.import(context, await friendly([numeric])),
    ).toMatchObject({
      rejected: 1,
      items: [{ fields: expect.arrayContaining(['recipientPhone']) }],
    });
    expect(orders.ingest).not.toHaveBeenCalled();
  });
});
