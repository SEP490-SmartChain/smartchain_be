import type {
  InvoiceLineViewDto,
  InvoiceSummaryDto,
} from '../dto/invoice-query.dto';
import { invoicePdf } from './invoice-pdf';

const serviceTariff = '106713cc-0d89-4326-8912-52cca5530c4a';
const freightTariff = '7c4f1d2e-5a3b-4c6d-9e8f-0a1b2c3d4e5f';

function invoiceBuilder(
  overrides: Partial<InvoiceSummaryDto> = {},
): InvoiceSummaryDto {
  return {
    id: 'invoice-1',
    contractId: 'contract-1',
    invoiceNo: 'FUL-2026-11-1',
    documentType: 'SERVICE',
    invoiceKind: 'SERVICE',
    documentStatus: 'ISSUED',
    periodKey: '2026-11',
    issuedAt: '2026-12-05T03:00:00.000Z',
    dueOn: '2026-12-12',
    totalVnd: '36650',
    paidVnd: '0',
    outstandingVnd: '0',
    paymentStatus: 'LEDGER',
    paymentRequired: false,
    ...overrides,
  };
}

function lineBuilder(
  overrides: Partial<InvoiceLineViewDto> = {},
): InvoiceLineViewDto {
  return {
    id: 'line-1',
    lineNo: 1,
    description: 'PICK_PACK_ORDER',
    quantity: '1.000000',
    unit: 'ORDER',
    unitPriceVnd: '0',
    amountVnd: '0',
    billableEventId: 'event-1',
    ledgerEntryId: null,
    feeType: 'PICK_PACK_ORDER',
    refType: 'ORDER',
    refId: 'order-1',
    eventAt: '2026-11-18T02:12:00.000Z',
    tariffVersionRef: serviceTariff,
    ...overrides,
  };
}

describe('invoicePdf', () => {
  it('prints seller-readable fee names, units and the plan reason instead of codes', () => {
    const lines = [
      lineBuilder(),
      lineBuilder({
        id: 'line-2',
        lineNo: 2,
        description: 'FREIGHT',
        feeType: 'FREIGHT',
        refType: 'RETURN_ORDER',
        unit: 'PARCEL',
        unitPriceVnd: '31650',
        amountVnd: '31650',
        tariffVersionRef: freightTariff,
      }),
      lineBuilder({
        id: 'line-3',
        lineNo: 3,
        description: 'RETURN_HANDLING',
        feeType: 'RETURN_HANDLING',
        refType: 'RETURN_ORDER',
        unit: 'PARCEL',
        unitPriceVnd: '5000',
        amountVnd: '5000',
      }),
    ];

    const pdf = invoicePdf(invoiceBuilder(), lines).toString();

    expect(pdf).toContain(
      '(Soan va dong goi don hang - 18/11 \\(trong goi\\)) Tj',
    );
    expect(pdf).toContain('(1 don) Tj');
    expect(pdf).toContain('(Phi van chuyen hoan hang - 18/11) Tj');
    expect(pdf).toContain('(1 kien) Tj');
    expect(pdf).toContain('(Xu ly hang hoan - 18/11) Tj');
    expect(pdf).not.toContain('PICK_PACK_ORDER');
    expect(pdf).not.toContain('Tariff:');
    expect(pdf).toContain(
      `Ma bang gia ap dung: ${serviceTariff}, ${freightTariff}`,
    );
  });

  it('explains ledger settlement for a service invoice instead of asking for a transfer', () => {
    const pdf = invoicePdf(invoiceBuilder(), [lineBuilder()]).toString();

    expect(pdf).toContain('(Da tru vao so tien) Tj');
    expect(pdf).toContain('CACH THANH TOAN');
    expect(pdf).toContain('TONG PHI TRONG KY:');
    expect(pdf).not.toContain('HUONG DAN THANH TOAN');
    expect(pdf).not.toContain('Cu phap CK');
  });

  it('headlines what the seller owes, not the deducted fee total, when the ledger is known', () => {
    const owing = invoicePdf(invoiceBuilder(), [lineBuilder()], undefined, {
      balanceVnd: '-522345',
      debtVnd: '522345',
      asOf: '2026-12-05T03:00:00.000Z',
    }).toString();

    expect(owing).toContain('SO TIEN SHOP CAN THANH TOAN:');
    expect(owing).toContain('(522,345 VND) Tj');
    expect(owing).toContain('(-522,345 VND) Tj');
    expect(owing).toContain(
      'Can thanh toan: 522,345 VND \\(tinh den 05/12/2026\\)',
    );
    expect(owing).not.toContain('TONG PHI TRONG KY:');

    const settled = invoicePdf(invoiceBuilder(), [lineBuilder()], undefined, {
      balanceVnd: '77004',
      debtVnd: '0',
      asOf: '2026-12-05T03:00:00.000Z',
    }).toString();

    expect(settled).toContain('(0 VND) Tj');
    expect(settled).toContain('So tien du, khong can thanh toan');
    expect(settled).toContain('Khong co cong no \\(tinh den 05/12/2026\\)');
  });

  it('keeps bank transfer instructions for a payable plan invoice', () => {
    const pdf = invoicePdf(
      invoiceBuilder({
        documentType: 'PLAN',
        invoiceKind: 'PLAN',
        paymentStatus: 'UNPAID',
        totalVnd: '4000000',
      }),
      [
        lineBuilder({
          description: 'PLAN_FEE',
          feeType: null,
          unit: 'MONTH',
          unitPriceVnd: '4000000',
          amountVnd: '4000000',
          billableEventId: null,
        }),
      ],
    ).toString();

    expect(pdf).toContain('HUONG DAN THANH TOAN');
    expect(pdf).toContain('TONG CONG CAN THANH TOAN:');
    expect(pdf).toContain('(Phi goi dich vu - 18/11) Tj');
  });

  it('keeps the sign of a negative claim credit line', () => {
    const pdf = invoicePdf(invoiceBuilder({ totalVnd: '-20000' }), [
      lineBuilder({
        description: 'CLAIM_CREDIT',
        feeType: null,
        unit: 'CLAIM',
        unitPriceVnd: '-20000',
        amountVnd: '-20000',
        billableEventId: null,
      }),
    ]).toString();

    expect(pdf).toContain('(Boi thuong khieu nai - 18/11) Tj');
    expect(pdf).toContain('(-20,000 VND) Tj');
  });
});
