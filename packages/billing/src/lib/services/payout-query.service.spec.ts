import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { PayoutQueryService } from './payout-query.service';
import { payoutPdfText } from '../../../testing/pdf-text';
const id = '10120001-0000-4000-8000-000000000001',
  feeId = '10120001-0000-4000-8000-000000000002',
  now = new Date('2026-11-02T02:00:00Z');
const actor: AuthPrincipal = {
  actorScope: 'TENANT',
  tenantId: id,
  userId: id,
  sessionId: id,
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
};
function fixture() {
  const amount = new Prisma.Decimal('9007199254740993');
  const row = {
    id,
    tenantId: id,
    status: 'SENT',
    revision: 1,
    orcaTenant: {
      name: 'Synthetic Shop',
      privateInternalNote: 'private-marker',
    },
    version: 2,
    periodStart: now,
    periodEnd: now,
    cutoffAt: now,
    reviewDeadlineAt: now,
    eligibleAmountVnd: amount,
    openingBalanceVnd: amount,
    closingBalanceVnd: amount,
    approvedAmountVnd: null,
    sentAt: now,
    confirmedAt: null,
    approvedAt: null,
    closedAt: null,
    privateInternalNote: 'private-marker',
  };
  const detail = jest.fn<Promise<unknown>, [unknown]>().mockResolvedValue(row),
    lines = jest.fn(async () => [
      {
        id,
        ledgerEntryId: id,
        includedAmountVnd: amount,
        lineStatus: 'ELIGIBLE',
        carryForwardFromLineId: null,
        orcaLedgerEntry: {
          entryType: 'COD_CREDIT',
          sourceType: 'SYNTHETIC',
          sourceId: id,
          componentKey: 'COD',
          postedAt: now,
          evidenceRef: 'private-marker',
        },
        orcaPayoutDisputePayoutLineId: [
          {
            id,
            reason: 'Pending review',
            status: 'OPEN',
            disputedAmountVnd: amount,
            resolutionReason: null,
            adjustmentEntryId: null,
          },
        ],
      },
    ]);
  const tx = {
    $executeRaw: jest.fn(),
    payoutStatement: {
      findFirst: detail,
      findMany: jest.fn(async () => [row, row]),
    },
    payoutLine: { findMany: lines },
    billableEvent: {
      findMany: jest.fn(async () => [{ id: feeId, feeType: 'FREIGHT' }]),
    },
    payoutDispute: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { orcaPayoutLine: { includedAmountVnd: amount } },
          { orcaPayoutLine: { includedAmountVnd: new Prisma.Decimal('-100') } },
        ]),
    },
    payoutTransfer: {
      findFirst: jest.fn().mockResolvedValue({
        id,
        bankReference: 'SYNTHETIC-REF',
        amountVnd: amount,
        confirmedAt: now,
        evidenceKey: 'private-marker',
      }),
    },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (_ctx: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work(tx),
    ),
  };
  return {
    service: new PayoutQueryService(db as unknown as PrismaService),
    row,
    detail,
    lines,
    billableEvents: tx.billableEvent.findMany,
    db,
    lock: tx.$executeRaw,
  };
}
describe('PayoutQueryService', () => {
  it('exports a scoped table with exact frozen money and no private fields', async () => {
    const f = fixture();

    const pdf = payoutPdfText(await f.service.pdf(actor, id))
      .flat()
      .join('\n');

    expect(pdf).toContain('SAO KÊ ĐỐI SOÁT');
    expect(pdf).toContain('Synthetic Shop');
    expect(pdf).toContain('+9,007,199,254,740,993');
    expect(pdf).toContain('Thu hộ COD');
    expect(pdf).toContain('Chưa duyệt');
    expect(pdf).not.toContain('private-marker');
    expect(f.detail).toHaveBeenCalledWith({
      where: { id, tenantId: id },
      include: { orcaTenant: { select: { name: true } } },
    });
    expect(f.lines).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: id, statementId: id },
        select: expect.objectContaining({
          orcaLedgerEntry: { select: { entryType: true } },
        }),
      }),
    );
  });
  it('rejects unavailable or unsent PDFs before reading financial lines', async () => {
    const f = fixture();
    f.detail.mockResolvedValueOnce(null);

    await expect(f.service.pdf(actor, id)).rejects.toMatchObject({
      code: 'COMMERCIAL.PAYOUT_NOT_FOUND',
    });
    f.row.status = 'DRAFT';
    await expect(f.service.pdf(actor, id)).rejects.toMatchObject({
      code: 'COMMERCIAL.PAYOUT_PDF_NOT_SENT',
    });
    f.row.status = 'SENT';
    f.detail.mockResolvedValueOnce({ ...f.row, cutoffAt: null });
    await expect(f.service.pdf(actor, id)).rejects.toMatchObject({
      code: 'COMMERCIAL.PAYOUT_PDF_NOT_SENT',
    });
    expect(f.lines).not.toHaveBeenCalled();
  });
  it('denies PDF exports for another seller or Seller Staff before querying', async () => {
    const f = fixture();

    await expect(f.service.pdf(actor, id, 'other')).rejects.toMatchObject({
      category: 'AUTHORIZATION',
    });
    await expect(
      f.service.pdf({ ...actor, roles: ['SELLER_STAFF'] }, id),
    ).rejects.toMatchObject({
      category: 'AUTHORIZATION',
    });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('returns exact immutable snapshot money and cursor without private columns', async () => {
    const f = fixture();
    const result = await f.service.list(actor, { limit: 1, cursor: id });
    expect(result.items[0]?.eligibleAmountVnd).toBe('9007199254740993');
    expect(result.pagination).toEqual({
      limit: 1,
      hasNext: true,
      nextCursor: id,
    });
    expect(JSON.stringify(result)).not.toContain('private-marker');
    expect(await f.service.detail(actor, id)).toMatchObject({
      id,
      isLegacy: false,
      status: 'SENT',
      review: {
        openDisputeCount: 2,
        disputedCreditsVnd: '9007199254740993',
        disputedDebitsVnd: '100',
      },
      transfer: {
        bankReference: 'SYNTHETIC-REF',
        amountVnd: '9007199254740993',
        confirmedAt: now.toISOString(),
      },
    });
    expect(JSON.stringify(await f.service.detail(actor, id))).not.toContain(
      'private-marker',
    );
    expect(f.lock).toHaveBeenCalledTimes(2);
    expect(f.lock.mock.invocationCallOrder[0]).toBeLessThan(
      f.detail.mock.invocationCallOrder[0] ?? 0,
    );
  });
  it('projects open disputes immediately without requiring Owner financial line writes', async () => {
    const f = fixture();
    const result = await f.service.lines(actor, id, { limit: 20 });
    expect(result.items[0]).toMatchObject({
      lineStatus: 'DISPUTED',
      amountVnd: '9007199254740993',
      disputes: [{ status: 'OPEN', amountVnd: '9007199254740993' }],
    });
    expect(result.pagination.hasNext).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-marker');
  });
  it('returns the billable fee type so a freight line is not shown as a generic service fee', async () => {
    const f = fixture();
    const [base] = await f.lines();
    if (!base) throw new Error('fixture line missing');
    f.lines.mockResolvedValueOnce([
      base,
      {
        ...base,
        id: feeId,
        orcaLedgerEntry: {
          ...base.orcaLedgerEntry,
          entryType: 'FEE',
          sourceType: 'BILLABLE_EVENT',
          sourceId: feeId,
          componentKey: 'freight-fee-v1',
        },
        orcaPayoutDisputePayoutLineId: [],
      },
    ]);

    const result = await f.service.lines(actor, id, { limit: 20 });

    expect(result.items.map((line) => line.feeType)).toEqual([null, 'FREIGHT']);
    expect(result.items[1]?.componentKey).toBe('freight-fee-v1');
    expect(f.billableEvents).toHaveBeenCalledWith({
      where: { tenantId: id, id: { in: [feeId] } },
      select: { id: true, feeType: true },
    });
  });
  it('rejects missing seller-scoped statements before querying their lines', async () => {
    const f = fixture();
    f.detail.mockResolvedValue(null);
    await expect(f.service.detail(actor, id)).rejects.toMatchObject({
      code: 'COMMERCIAL.PAYOUT_NOT_FOUND',
    });
    await expect(
      f.service.lines(actor, id, { limit: 20 }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_NOT_FOUND' });
    expect(f.lines).not.toHaveBeenCalled();
  });
  it('denies cross-seller statements before opening the transaction', async () => {
    const f = fixture();
    await expect(f.service.detail(actor, id, 'other')).rejects.toMatchObject({
      category: 'AUTHORIZATION',
    });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
});
