import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Workbook } from 'exceljs';

import { IngestOrderDto } from '../dto/ingest-order.dto';
import { validateOrderMoney } from './order-money';
import { hashOrderPayload } from './order-payload-hash';
import { readOrderWorkbook } from './order-workbook';
import { simpleOrderTemplate } from './simple-order-workbook';

const direct = () =>
  plainToInstance(IngestOrderDto, {
    externalOrderCode: 'DIRECT-1',
    sourceChannel: 'manual',
    recipientName: 'Test receiver',
    recipientPhone: '0900000000',
    recipientAddress: 'Test address',
    toProvinceCode: '01',
    toWardCode: '00001',
    collectionAmount: '220000',
    items: [{ productId: '00000000-0000-4000-8000-000000000001', qty: 2 }],
  });
describe('Direct collection intake', () => {
  it.each(['0', '220000', '999999999999'])(
    'accepts explicit total %s without sale prices or payment fields',
    async (amount) => {
      const input = direct();
      input.collectionAmount = amount;
      expect(
        await validate(input, { whitelist: true, forbidNonWhitelisted: true }),
      ).toEqual([]);
      expect(() => validateOrderMoney(input)).not.toThrow();
    },
  );
  it.each(['', '-1', '1.5', '1000000000000'])(
    'rejects invalid collection %s',
    async (amount) => {
      const input = direct();
      input.collectionAmount = amount;
      expect((await validate(input)).length).toBeGreaterThan(0);
      expect(() => validateOrderMoney(input)).toThrow();
    },
  );
  it('rejects ambiguous money instead of adding buyer shipping twice', () => {
    const input = direct();
    input.customerShippingFee = '20000';
    expect(() => validateOrderMoney(input)).toThrow(
      expect.objectContaining({ code: 'ORDERS.INVALID_PAYMENT_BREAKDOWN' }),
    );
  });
  it('keeps replay hashes stable and conflicts on changed collection or note', () => {
    const input = direct();
    expect(hashOrderPayload(direct())).toBe(hashOrderPayload(input));
    expect(hashOrderPayload({ ...input, collectionAmount: '0' })).not.toBe(
      hashOrderPayload(input),
    );
    expect(hashOrderPayload({ ...input, deliveryNote: 'Call first' })).not.toBe(
      hashOrderPayload(input),
    );
  });
  it.each([false, true])(
    'round trips grouped direct template (live=%s), rejects missing totals and ignores result cells',
    async (live) => {
      const template = await simpleOrderTemplate(
        { products: [{ sku: 'SKU-A', name: 'Product' }], locations: [] },
        live,
      );
      const book = new Workbook();
      await book.xlsx.load(
        Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
      );
      const sheet = book.getWorksheet(live ? 'Orders' : 'Nhap don');
      if (!sheet) throw new Error('Missing input sheet');
      [
        'DIRECT-1',
        'Test',
        '0900000000',
        'Test address',
        'Hà Nội',
        'Ba Đình',
        'SKU-A',
        2,
        220000,
      ].forEach((value, i) => {
        sheet.getCell(2, i + 1).value = value;
      });
      sheet.getCell('A3').value = 'DIRECT-1';
      sheet.getCell('G3').value = 'SKU-B';
      sheet.getCell('H3').value = 1;
      if (live) sheet.getCell('M2').value = 'Untrusted old success';
      const bytes = async () => Buffer.from(await book.xlsx.writeBuffer());
      const rows = await readOrderWorkbook(await bytes());
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        invalidFields: [],
        excelRows: [2, 3],
        payload: {
          collectionAmount: '220000',
          items: [
            { sku: 'SKU-A', qty: 2 },
            { sku: 'SKU-B', qty: 1 },
          ],
        },
      });
      expect(rows[0]?.payload).not.toHaveProperty('codAmount');
      sheet.getCell('I2').value = null;
      expect(
        (await readOrderWorkbook(await bytes()))[0]?.invalidFields,
      ).toContain('collectionAmount');
      sheet.getCell('I2').value = 0;
      expect(
        (await readOrderWorkbook(await bytes()))[0]?.invalidFields,
      ).toEqual([]);
      sheet.getCell('I2').value = { formula: '100+100', result: 200 };
      expect(
        (await readOrderWorkbook(await bytes()))[0]?.invalidFields,
      ).toContain('collectionAmount');
    },
  );
});
