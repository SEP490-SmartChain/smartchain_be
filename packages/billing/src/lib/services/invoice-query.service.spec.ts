import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Prisma, type InvoiceStatus } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { BillingClock } from './billing-clock';
import { InvoiceQueryService } from './invoice-query.service';

const id = '10220001-0000-4000-8000-000000000001';
const actor: AuthPrincipal = {
  userId: id,
  sessionId: id,
  tenantId: id,
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
};

async function fixture(
  count = 101,
  status: InvoiceStatus = 'ISSUED',
  config: Record<string, string> = {},
) {
  const rows = Array.from({ length: count }, (_, i) => ({
    id: `line-${i}`,
    lineNo: i + 1,
    descriptionSnapshot: `Storage day ${i + 1}`,
    quantity: new Prisma.Decimal('1.234567'),
    unit: 'm3-day',
    unitPriceVnd: new Prisma.Decimal(1000),
    amountVnd: new Prisma.Decimal(1235),
    billableEventId: id,
    ledgerEntryId: null,
    orcaBillableEvent: {
      feeType: 'STORAGE_M3_DAY',
      refType: 'DAILY_STORAGE_RUN',
      refId: id,
      eventAt: new Date('2026-10-01'),
      tariffVersionRef: 'FROZEN-1',
    },
  }));
  const tx = {
    sellerLedgerEntry: {
      aggregate: jest.fn().mockResolvedValue({
        _sum: { signedAmountVnd: new Prisma.Decimal(-522345) },
      }),
    },
    invoice: {
      findFirst: jest.fn().mockResolvedValue({
        id,
        contractId: id,
        invoiceNo: 'TEST-1022',
        documentType: 'SERVICE',
        status,
        periodKey: '2026-10',
        issuedAt: new Date('2026-11-01'),
        dueOn: new Date('2026-11-08'),
        totalVnd: new Prisma.Decimal(count * 1235),
        orcaPaymentObligationInvoiceId: [],
      }),
    },
    invoiceLine: {
      findMany: jest.fn(
        async (query: { take: number; cursor?: { id: string } }) => {
          const start = query.cursor
            ? rows.findIndex((row) => row.id === query.cursor?.id) + 1
            : 0;
          return rows.slice(start, start + query.take);
        },
      ),
    },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (_context: unknown, run: (value: typeof tx) => Promise<unknown>) =>
        run(tx),
    ),
  };
  const module = await Test.createTestingModule({
    providers: [
      InvoiceQueryService,
      {
        provide: ConfigService,
        useValue: { get: (key: string) => config[key] },
      },
      { provide: PrismaService, useValue: db },
      {
        provide: BillingClock,
        useValue: { now: () => new Date('2026-11-01') },
      },
    ],
  }).compile();
  return { module, db, tx, service: module.get(InvoiceQueryService) };
}

describe('InvoiceQueryService.pdf', () => {
  it('exports every frozen line beyond one page in a single seller-scoped transaction', async () => {
    const f = await fixture();
    try {
      const pdf = await f.service.pdf(actor, id);

      expect(f.db.withOrcaActor).toHaveBeenCalledTimes(1);
      expect(f.db.withOrcaActor).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: id, action: 'finance.read' }),
        expect.any(Function),
      );
      expect(f.tx.invoice.findFirst).toHaveBeenCalledTimes(1);
      expect(f.tx.invoiceLine.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tenantId: id, invoiceId: id },
          orderBy: { lineNo: 'asc' },
          take: 10001,
          select: expect.objectContaining({ amountVnd: true }),
        }),
      );
      expect(pdf.toString()).toContain('(101) Tj');
      expect(pdf.toString()).toContain('(Luu kho hang hoa - 01/10) Tj');
      expect(pdf.toString()).toContain('(1.234567 m3-day) Tj');
      expect(pdf.toString()).toContain('(1,235 d) Tj');
      expect(pdf.toString()).toContain('Ma bang gia ap dung: FROZEN-1');
      expect(pdf.toString()).not.toContain('Tariff:');
      expect(pdf.toString()).toContain('SO TIEN SHOP CAN THANH TOAN:');
      expect(pdf.toString()).toContain('(522,345 VND) Tj');
      expect(pdf.toString()).toContain('So du cua shop ngay 01/11/2026:');
      expect(f.tx.sellerLedgerEntry.aggregate).toHaveBeenCalledWith({
        where: {
          tenantId: id,
          accountKind: 'OPERATING',
          postedAt: { lte: new Date('2026-11-01') },
        },
        _sum: { signedAmountVnd: true },
      });
      expect(await f.service.pdf(actor, id)).toEqual(pdf);
    } finally {
      await f.module.close();
    }
  });

  it('rejects a 10,001-line document with one bounded read', async () => {
    const f = await fixture(10001);
    try {
      await expect(f.service.pdf(actor, id)).rejects.toMatchObject({
        code: 'COMMERCIAL.INVOICE_EXPORT_LIMIT',
      });
      expect(f.db.withOrcaActor).toHaveBeenCalledTimes(1);
      expect(f.tx.invoiceLine.findMany).toHaveBeenCalledTimes(1);
    } finally {
      await f.module.close();
    }
  });

  it('exports an invoice exactly at the 10,000-line boundary', async () => {
    const f = await fixture(10000);
    try {
      const pdf = await f.service.pdf(actor, id);

      expect(pdf.toString()).toContain('(10000) Tj');
      expect(pdf.length).toBeLessThanOrEqual(4 * 1024 * 1024);
      expect(f.db.withOrcaActor).toHaveBeenCalledTimes(1);
    } finally {
      await f.module.close();
    }
  });

  it('rejects a draft before reading its lines', async () => {
    const f = await fixture(1, 'DRAFT');
    try {
      await expect(f.service.pdf(actor, id)).rejects.toMatchObject({
        code: 'COMMERCIAL.INVOICE_PDF_NOT_ISSUED',
      });
      expect(f.tx.invoiceLine.findMany).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });

  it('rejects a different seller target before opening a transaction', async () => {
    const f = await fixture();
    try {
      await expect(
        f.service.pdf(actor, id, '10220002-0000-4000-8000-000000000001'),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_SCOPE_DENIED' });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });
});

const receiving = {
  SEPAY_BANK_CODE: 'MB',
  SEPAY_BANK_BIN: '970422',
  SEPAY_ACCOUNT_NUMBER: '000123456789',
};
const payable = (documentType = 'ONBOARDING', paid = '250') => ({
  id,
  contractId: id,
  invoiceNo: `ONB-${id}`,
  documentType,
  status: 'ISSUED',
  periodKey: '2026-11',
  issuedAt: new Date('2026-11-01'),
  dueOn: new Date('2026-11-08'),
  totalVnd: new Prisma.Decimal('1000'),
  orcaPaymentObligationInvoiceId: [
    {
      amountDueVnd: new Prisma.Decimal('1000'),
      ledgerOffsets: [],
      orcaPaymentAllocationPaymentObligationId: [
        {
          amountVnd: new Prisma.Decimal(paid),
          orcaPaymentTransaction: { status: 'VERIFIED' },
        },
      ],
    },
  ],
});

describe('InvoiceQueryService.paymentInstructions', () => {
  it('encodes only the outstanding amount on the authenticated Owner read path', async () => {
    const f = await fixture(1, 'ISSUED', receiving);
    try {
      f.tx.invoice.findFirst.mockResolvedValue(payable());
      const result = await f.service.paymentInstructions(actor, id);
      expect(result.amountVnd).toBe('750');
      expect(result.verificationRequired).toBe(true);
      expect(result.bankTransfer).toMatchObject({
        bankCode: 'MB',
        content: `ORCAONB${id.replaceAll('-', '').toUpperCase()}`,
      });
      expect(result.bankTransfer?.qrPayload).toContain('5403750');
      expect(f.db.withOrcaActor).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: id, action: 'finance.read' }),
        expect.any(Function),
      );
      expect(f.tx.invoice.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id, tenantId: id } }),
      );
    } finally {
      await f.module.close();
    }
  });
  it('preserves manual instructions without automatic SePay QR for ADJUSTMENT', async () => {
    const f = await fixture(1, 'ISSUED', receiving);
    try {
      f.tx.invoice.findFirst.mockResolvedValue(payable('ADJUSTMENT'));
      expect(
        (await f.service.paymentInstructions(actor, id)).bankTransfer,
      ).toBeUndefined();
    } finally {
      await f.module.close();
    }
  });
  it('returns SePay QR instructions for PLAN subscription invoices', async () => {
    const f = await fixture(1, 'ISSUED', receiving);
    try {
      f.tx.invoice.findFirst.mockResolvedValue({
        ...payable('PLAN'),
        invoiceNo: `SUB-2026-12-${id}`,
      });
      const result = await f.service.paymentInstructions(actor, id);
      expect(result.bankTransfer?.content).toMatch(/^ORCASUB202612/);
      expect(result.bankTransfer?.qrPayload).toContain('5403750');
    } finally {
      await f.module.close();
    }
  });
  it('keeps legacy instructions when bank setup is missing', async () => {
    const f = await fixture(1);
    try {
      f.tx.invoice.findFirst.mockResolvedValue(payable());
      expect(await f.service.paymentInstructions(actor, id)).toMatchObject({
        amountVnd: '750',
        method: 'VERIFIED_BANK_TRANSFER',
      });
      expect(
        (await f.service.paymentInstructions(actor, id)).bankTransfer,
      ).toBeUndefined();
    } finally {
      await f.module.close();
    }
  });
  it.each([
    ['ONBOARDING', '1000'],
    ['SERVICE', '250'],
  ])('rejects a paid or non-payable invoice %s', async (kind, paid) => {
    const f = await fixture(1, 'ISSUED', receiving);
    try {
      f.tx.invoice.findFirst.mockResolvedValue(payable(kind, paid));
      await expect(
        f.service.paymentInstructions(actor, id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_NOT_PAYABLE' });
    } finally {
      await f.module.close();
    }
  });
  it.each([
    { ...actor, roles: ['SELLER_STAFF'] as const },
    {
      ...actor,
      actorScope: 'PLATFORM' as const,
      tenantId: null,
      roles: ['ORCA_ACCOUNTANT'] as const,
    },
  ])(
    'rejects non-Owner instructions before reading financial data %#',
    async (principal) => {
      const f = await fixture(1, 'ISSUED', receiving);
      try {
        await expect(
          f.service.paymentInstructions(principal, id),
        ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_OWNER_REQUIRED' });
        expect(f.db.withOrcaActor).not.toHaveBeenCalled();
      } finally {
        await f.module.close();
      }
    },
  );
  it('does not find a different seller invoice and does not expose webhook credentials', async () => {
    const f = await fixture(1, 'ISSUED', {
      ...receiving,
      SEPAY_WEBHOOK_SECRET: 'synthetic-private-secret',
    });
    try {
      f.tx.invoice.findFirst.mockResolvedValueOnce(null);
      await expect(
        f.service.paymentInstructions(actor, id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_NOT_FOUND' });
      f.tx.invoice.findFirst.mockResolvedValue(payable());
      expect(
        JSON.stringify(await f.service.paymentInstructions(actor, id)),
      ).not.toContain('synthetic-private-secret');
    } finally {
      await f.module.close();
    }
  });
});
