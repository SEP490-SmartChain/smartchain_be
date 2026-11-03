import { Test } from '@nestjs/testing';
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

async function fixture(count = 101, status: InvoiceStatus = 'ISSUED') {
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
      expect(pdf.toString()).toContain('101. Storage day 101');
      expect(pdf.toString()).toContain(
        'Qty 1.234567 m3-day x 1000 VND = 1235 VND',
      );
      expect(pdf.toString()).toContain('Tariff: FROZEN-1');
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

      expect(pdf.toString()).toContain('10000. Storage day 10000');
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
