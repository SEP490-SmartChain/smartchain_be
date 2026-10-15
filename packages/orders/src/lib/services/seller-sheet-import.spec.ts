import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Workbook } from 'exceljs';
import type { CatalogService, OrderLocationsService } from '@orca/catalog';

import {
  sellerSheetTemplate,
  PAYMENT_TEMPLATE_COLUMNS,
} from '../domain/friendly-order-workbook';
import { readOrderWorkbook } from '../domain/order-workbook';
import { validateOrderMoney } from '../domain/order-money';
import type { FriendlyChannelOrderDto } from '../dto/friendly-channel-order.dto';
import type { IngestOrderDto } from '../dto/ingest-order.dto';
import { ChannelOrderEntryService } from './channel-order-entry.service';
import { OrderImportService } from './order-import.service';
import type { OrdersService } from './orders.service';

const products = [
  { sku: 'MUG', name: 'Cốc', id: '00000000-0000-4000-8000-000000000001' },
  { sku: 'CAP', name: 'Mũ', id: '00000000-0000-4000-8000-000000000002' },
];
const locations = [
  {
    code: '01',
    name: 'Thành phố Hà Nội',
    type: 'PROVINCE' as const,
    parentCode: null,
  },
  {
    code: '00001',
    name: 'Phường Ba Đình',
    type: 'WARD' as const,
    parentCode: '01',
  },
];
const context = {
  actorScope: 'TENANT',
  tenantId: 'test-seller',
  sellerUserId: 'test-user',
  action: 'orders.create',
} as const;
async function sheetBook() {
  const template = await sellerSheetTemplate({ products, locations });
  const book = new Workbook();
  await book.xlsx.load(
    Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
  );
  return book;
}
function fill(
  book: Workbook,
  discount = 30000,
  paid = 100000,
  shipping = 30000,
  shippingPaid = 0,
) {
  const sheet = required(book.getWorksheet('Orders'));
  sheet.getRow(2).values = [
    'SHOP-001',
    'Người nhận kiểm thử',
    '0900000001',
    '12 Đường kiểm thử',
    'Thành phố Hà Nội',
    'Phường Ba Đình',
    'MUG — Cốc',
    2,
    89000,
    discount,
    paid,
    shipping,
    shippingPaid,
    shipping ? 'Khách trả phí giao hàng' : 'Shop miễn phí giao hàng',
    'Không',
    'Trạng thái không đáng tin',
    'Thông báo cũ',
    'tham-chieu-gia',
    '2',
    '3',
  ];
  sheet.getRow(3).values = [
    'SHOP-001',
    '',
    '',
    '',
    '',
    '',
    'CAP — Mũ',
    1,
    129000,
    '',
    '',
    '',
    '',
    '',
    'Không',
    '',
    '',
    '',
    '2',
    '3',
  ];
  return sheet;
}
function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Required test fixture is missing');
  return value;
}

const bytes = async (book: Workbook) =>
  Buffer.from(await book.xlsx.writeBuffer());

describe('Google Sheets XLSX upload', () => {
  it.each([
    ['partial payment', 30000, 100000, 30000, 0, '207000'],
    ['prepaid', 0, 307000, 30000, 30000, '0'],
    ['free shipping', 10000, 0, 0, 0, '297000'],
    ['shipping deposit', 0, 50000, 30000, 10000, '277000'],
  ] as const)(
    'matches Excel and the real n8n mapper/channel entry for %s',
    async (_name, discount, paid, shipping, shippingPaid, collection) => {
      const book = await sheetBook();
      const sheet = fill(book, discount, paid, shipping, shippingPaid);
      // A native export can contain a hidden backup and hundreds of unused prepared rows.
      book.addWorksheet('Lưu trữ mẫu cũ', { state: 'hidden' });
      sheet.getCell('T1000').value = '3';
      const directory = {
        list: jest.fn().mockResolvedValue(locations),
        channelOptions: jest.fn().mockResolvedValue({ products, locations }),
      };
      const catalog = {
        resolveOrderSkus: jest.fn().mockResolvedValue(products),
      };
      const orders = {
        ingest: jest
          .fn()
          .mockImplementation(
            (_client: unknown, _key: string, input: IngestOrderDto) => {
              validateOrderMoney(input);
              return {
                orderId: '00000000-0000-4000-8000-000000000003',
                status: 'RECEIVED',
              };
            },
          ),
        findReplay: jest.fn().mockResolvedValue(null),
      };
      const importer = new OrderImportService(
        orders as unknown as OrdersService,
        catalog as unknown as CatalogService,
        directory as unknown as OrderLocationsService,
      );
      expect(
        await importer.import(context, await bytes(book), true),
      ).toMatchObject({ ready: 1, rejected: 0 });
      expect(orders.ingest).not.toHaveBeenCalled();
      expect(await importer.import(context, await bytes(book))).toMatchObject({
        accepted: 1,
        rejected: 0,
      });
      const uploaded = required(orders.ingest.mock.calls[0])[2];
      const rows = [2, 3].map((row) =>
        Object.fromEntries([
          ['row_number', row],
          ...Array.from({ length: 20 }, (_, i) => [
            String(sheet.getCell(1, i + 1).value),
            sheet.getCell(row, i + 1).value ?? '',
          ]),
        ]),
      );
      required(rows[0])['Gửi đơn'] = 'Có';
      required(rows[0])['Tham chiếu ORCA'] = '';
      const mapped: { payload: FriendlyChannelOrderDto }[] = JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `import {mapSellerSheetRows} from './infrastructure/n8n/seller-sheet-mapping.mjs'; let s=''; for await (const c of process.stdin) s+=c; console.log(JSON.stringify(mapSellerSheetRows(JSON.parse(s))));`,
          ],
          {
            cwd: resolve(__dirname, '../../../../..'),
            input: JSON.stringify(rows),
            encoding: 'utf8',
          },
        ),
      ) as { payload: FriendlyChannelOrderDto }[];
      const channel = new ChannelOrderEntryService(
        directory as unknown as OrderLocationsService,
        orders as unknown as OrdersService,
      );
      await channel.create(
        { tenantId: context.tenantId, apiKeyId: 'test-key' },
        'sheet.SHOP-001',
        required(mapped[0]).payload,
      );
      const online = required(orders.ingest.mock.calls[1])[2];
      expect(
        JSON.parse(
          JSON.stringify({
            ...uploaded,
            items: [...uploaded.items].sort((a, b) =>
              a.productId.localeCompare(b.productId),
            ),
          }),
        ) as unknown,
      ).toEqual(
        JSON.parse(
          JSON.stringify({
            ...online,
            items: [...online.items].sort((a, b) =>
              a.productId.localeCompare(b.productId),
            ),
          }),
        ) as unknown,
      );
      expect(
        String(
          BigInt(uploaded.codAmount) + BigInt(uploaded.customerShippingFee),
        ),
      ).toBe(collection);
      expect(uploaded.toProvinceCode).toBe('01');
      expect(uploaded.toWardCode).toBe('00001');
      expect(uploaded.declaredValue).toBe('307000');
      expect(uploaded.items).toHaveLength(2);

      const excel = new Workbook();
      const target = excel.addWorksheet('Don hang');
      target.addRow(PAYMENT_TEMPLATE_COLUMNS);
      for (const row of [2, 3])
        target.addRow([
          ...Array.from(
            { length: 14 },
            (_, i) => sheet.getCell(row, i + 1).value,
          ),
          '',
          'Google Sheets',
          '',
        ]);
      await importer.import(context, await bytes(excel));
      expect(required(orders.ingest.mock.calls[2])[2]).toEqual(uploaded);
    },
  );

  it('ignores writeback formulas but rejects input formulas and conflicting payments', async () => {
    const book = await sheetBook();
    const sheet = fill(book);
    sheet.getCell('P2').value = { formula: '1+1', result: 2 };
    expect((await readOrderWorkbook(await bytes(book)))[0]).toMatchObject({
      invalidFields: [],
      excelRows: [2, 3],
    });
    sheet.getCell('I3').value = { formula: '1+1', result: 129000 };
    expect(
      required((await readOrderWorkbook(await bytes(book)))[0]).invalidFields,
    ).toContain('unitPrice');
    sheet.getCell('I3').value = 129000;
    sheet.getCell('K3').value = 50000;
    expect(
      required((await readOrderWorkbook(await bytes(book)))[0]).invalidFields,
    ).toContain('paymentBreakdown');
  });

  it('keeps physical row numbers and rejects unsupported versions, missing codes and empty files', async () => {
    const book = await sheetBook();
    const sheet = fill(book);
    sheet.getRow(9).values = sheet.getRow(3).values;
    sheet.getRow(3).values = [];
    expect(
      required((await readOrderWorkbook(await bytes(book)))[0]).excelRows,
    ).toEqual([2, 9]);
    sheet.getCell('T9').value = '4';
    await expect(readOrderWorkbook(await bytes(book))).rejects.toMatchObject({
      code: 'ORDERS.INVALID_WORKBOOK',
    });
    sheet.getCell('T9').value = '3';
    sheet.getCell('A2').value = '';
    expect(
      required((await readOrderWorkbook(await bytes(book)))[0]).invalidFields,
    ).toContain('rowId');
    await expect(
      readOrderWorkbook(await bytes(await sheetBook())),
    ).rejects.toMatchObject({ code: 'ORDERS.EMPTY_WORKBOOK' });
  });

  it('rejects overpayments and more than 100 filled product rows', async () => {
    const book = await sheetBook();
    const sheet = fill(book, 30000, 300000);
    expect((await readOrderWorkbook(await bytes(book)))[0]).toMatchObject({
      invalidFields: ['paymentBreakdown'],
      issues: [
        {
          field: 'goodsPaidAmount',
          reason: 'MAX_AMOUNT',
          amount: '300000',
          maximum: '277000',
        },
      ],
    });
    for (let row = 4; row <= 102; row++) {
      sheet.getRow(row).values = sheet.getRow(3).values;
    }
    await expect(readOrderWorkbook(await bytes(book))).rejects.toMatchObject({
      code: 'ORDERS.INVALID_WORKBOOK',
    });
  });
});
