import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { validateOrderMoney } from './order-money';
import { hashOrderPayload } from './order-payload-hash';
import type { OrderIntakeInput } from './order-intake.types';
import { IngestOrderDto } from '../dto/ingest-order.dto';
import { Workbook } from 'exceljs';
import {
  PAYMENT_ORDER_COLUMNS,
  readFriendlyOrders,
} from './friendly-order-workbook';

const input = {
  externalOrderCode: 'payment-test',
  sourceChannel: 'manual',
  recipientName: 'Test',
  recipientPhone: '0900000000',
  recipientAddress: 'Test',
  toProvinceCode: '01',
  toWardCode: '00001',
  items: [
    {
      productId: '00000000-0000-4000-8000-000000000001',
      qty: 2,
      unitPrice: '200000',
    },
  ],
  declaredValue: '400000',
  codAmount: '250000',
  customerShippingFee: '20000',
  shippingFeePayer: 'RECIPIENT',
  paymentBreakdown: {
    discountAmount: '50000',
    goodsPaidAmount: '100000',
    shippingChargeAmount: '30000',
    shippingPaidAmount: '10000',
  },
} satisfies OrderIntakeInput;
describe('Explicit payment snapshot', () => {
  it.each([
    ['discountAmount', '400001', '400000'],
    ['goodsPaidAmount', '350001', '350000'],
    ['shippingPaidAmount', '30001', '30000'],
  ])(
    'reports %s with exact entered and maximum amounts',
    (field, amount, maximum) => {
      expect(() =>
        validateOrderMoney({
          ...input,
          paymentBreakdown: { ...input.paymentBreakdown, [field]: amount },
        }),
      ).toThrow(
        expect.objectContaining({
          details: { field, reason: 'MAX_AMOUNT', amount, maximum },
        }),
      );
    },
  );
  it('keeps price, discount, deposits and customer shipping separate', () => {
    expect(() => validateOrderMoney(input)).not.toThrow();
  });
  it.each([
    { discountAmount: '400001' },
    { goodsPaidAmount: '350001' },
    { shippingPaidAmount: '30001' },
    { discountAmount: '0' },
  ])('rejects overpayment or inconsistent derived COD: %j', (patch) => {
    expect(() =>
      validateOrderMoney({
        ...input,
        paymentBreakdown: { ...input.paymentBreakdown, ...patch },
      }),
    ).toThrow(
      expect.objectContaining({ code: 'ORDERS.INVALID_PAYMENT_BREAKDOWN' }),
    );
  });
  it('rejects customer shipping charges when the shop offers free shipping', () => {
    expect(() =>
      validateOrderMoney({ ...input, shippingFeePayer: 'SENDER' }),
    ).toThrow();
  });
  it('preserves legacy payload hashes and binds all new monetary declarations', () => {
    const { paymentBreakdown, ...legacy } = input;
    expect(hashOrderPayload(legacy)).toBe(
      hashOrderPayload({ ...legacy, paymentBreakdown: undefined }),
    );
    expect(hashOrderPayload(input)).not.toBe(
      hashOrderPayload({
        ...input,
        paymentBreakdown: {
          ...paymentBreakdown,
          discountAmount: '49999',
          goodsPaidAmount: '100001',
        },
      }),
    );
  });
  it('returns the pre-tier hash for omitted or ECONOMY tiers and a new hash for EXPRESS', () => {
    const preTierHash = createHash('sha256')
      .update(
        JSON.stringify({
          externalOrderCode: input.externalOrderCode,
          sourceChannel: input.sourceChannel,
          recipientName: input.recipientName,
          recipientPhone: input.recipientPhone,
          recipientAddress: input.recipientAddress,
          toProvinceCode: input.toProvinceCode,
          toWardCode: input.toWardCode,
          codAmount: input.codAmount,
          declaredValue: input.declaredValue,
          customerShippingFee: input.customerShippingFee,
          shippingFeePayer: input.shippingFeePayer,
          paymentBreakdown: input.paymentBreakdown,
          items: input.items,
        }),
      )
      .digest('hex');

    expect(hashOrderPayload(input)).toBe(preTierHash);
    expect(hashOrderPayload({ ...input, deliveryTier: 'ECONOMY' })).toBe(
      preTierHash,
    );
    expect(hashOrderPayload({ ...input, deliveryTier: 'BALANCED' })).not.toBe(
      hashOrderPayload(input),
    );
    expect(hashOrderPayload({ ...input, deliveryTier: 'BALANCED' })).not.toBe(
      hashOrderPayload({ ...input, deliveryTier: 'EXPRESS' }),
    );
    expect(hashOrderPayload({ ...input, deliveryTier: 'EXPRESS' })).not.toBe(
      preTierHash,
    );
  });
  it('binds the Excel shipping policy even when the known amounts are identical', () => {
    const noFee = {
      ...input,
      customerShippingFee: '0',
      paymentBreakdown: {
        ...input.paymentBreakdown,
        shippingChargeAmount: '0',
        shippingPaidAmount: '0',
      },
    };
    const fixed = {
      ...noFee,
      excelShipPolicy: { mode: 'CUSTOMER_FIXED', agreedFeeVnd: '0' },
    } as const;
    const auto = {
      ...noFee,
      excelShipPolicy: { mode: 'CUSTOMER_CARRIER_QUOTE' },
    } as const;
    expect(() => validateOrderMoney(auto)).not.toThrow();
    expect(() => validateOrderMoney(fixed)).not.toThrow();
    expect(
      new Set([
        hashOrderPayload(noFee),
        hashOrderPayload(fixed),
        hashOrderPayload(auto),
      ]).size,
    ).toBe(3);
  });
  it('rejects Excel-only metadata from the public intake DTO', async () => {
    const malicious = plainToInstance(IngestOrderDto, {
      ...input,
      excelShipPolicy: { mode: 'CUSTOMER_CARRIER_QUOTE' },
    });
    expect(
      await validate(malicious, {
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          property: 'excelShipPolicy',
          constraints: { whitelistValidation: expect.any(String) },
        }),
      ]),
    );
  });
  it.each([
    null,
    {},
    { ...input.paymentBreakdown, extra: '0' },
    { ...input.paymentBreakdown, goodsPaidAmount: '1.5' },
  ])('rejects malformed nested declarations: %j', async (paymentBreakdown) => {
    expect(
      await validate(
        plainToInstance(IngestOrderDto, { ...input, paymentBreakdown }),
        { whitelist: true, forbidNonWhitelisted: true },
      ),
    ).not.toHaveLength(0);
  });
  it('calculates one payment snapshot for a multi-item Excel order and skips unused rows', () => {
    const book = new Workbook();
    const sheet = book.addWorksheet('Don hang');
    sheet.addRow(PAYMENT_ORDER_COLUMNS);
    sheet.addRow([
      'X',
      'Test',
      '0900000000',
      'Street',
      'Province',
      'Ward',
      'MUG',
      1,
      200000,
      50000,
      100000,
      30000,
      10000,
      'Khách trả phí giao hàng',
      '',
      '',
    ]);
    sheet.addRow(['X', '', '', '', '', '', 'TEE', 2, 100000]);
    sheet.getCell('Q4').value = '00000000-0000-4000-8000-000000000001';
    const rows = readFriendlyOrders(sheet);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      invalidFields: [],
      excelRows: [2, 3],
      payload: {
        codAmount: '250000',
        customerShippingFee: '20000',
        declaredValue: '400000',
        paymentBreakdown: input.paymentBreakdown,
      },
    });
  });
});
