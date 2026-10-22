import { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { LedgerFacade } from './ledger-facade.service';

const tenantId = '10120001-0000-4000-8000-000000000001',
  sourceId = '10120001-0000-4000-8000-000000000002',
  now = new Date('2026-11-02T02:00:00Z');
const source = {
  tenantId,
  sourceId,
  sourceType: 'PAYMENT_TRANSACTION' as const,
};
function fixture() {
  const evidence = {
    account_kind: 'OPERATING',
    entry_type: 'PAYMENT',
    amount_vnd: new Prisma.Decimal(100),
    source_type: 'BANK_RECEIPT',
    component_key: 'RECEIPT',
    effective_at: now,
    evidence_ref: 'synthetic-proof',
  };
  const create = jest.fn(async () => ({ id: sourceId })),
    prior = jest.fn<Promise<unknown>, []>().mockResolvedValue(null),
    raw = jest.fn(async () => [evidence]),
    outbox = jest.fn(async () => ({ count: 1 }));
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: raw,
    sellerLedgerEntry: { findUnique: prior, create },
    outboxEvent: { createMany: outbox },
  };
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _job: unknown,
        _action: unknown,
        work: (tx: unknown) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  return {
    service: new LedgerFacade(db as unknown as PrismaService, {
      now: () => now,
    }),
    evidence,
    create,
    prior,
    raw,
    outbox,
    db,
  };
}
describe('LedgerFacade verified financial credit', () => {
  it('posts source-derived money once with an injected clock and durable source reference', async () => {
    const f = fixture();
    expect(await f.service.credit(source)).toEqual({
      entryIds: [sourceId],
      isReplay: false,
    });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        sourceId,
        sourceType: 'BANK_RECEIPT',
        signedAmountVnd: new Prisma.Decimal(100),
        postedAt: now,
        evidenceRef: 'synthetic-proof',
      }),
    });
    expect(f.outbox).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ type: 'ledger.credit_posted', tenantId }),
      ],
    });
  });
  it('replays identical approved evidence without any additional posting', async () => {
    const f = fixture();
    f.prior.mockResolvedValue({
      id: sourceId,
      entryType: 'PAYMENT',
      signedAmountVnd: new Prisma.Decimal(100),
      evidenceRef: 'synthetic-proof',
    });
    expect(await f.service.credit(source)).toEqual({
      entryIds: [sourceId],
      isReplay: true,
    });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it('rejects different evidence under an existing financial key', async () => {
    const f = fixture();
    f.prior.mockResolvedValue({
      id: sourceId,
      entryType: 'PAYMENT',
      signedAmountVnd: new Prisma.Decimal(99),
      evidenceRef: 'synthetic-proof',
    });
    await expect(f.service.credit(source)).rejects.toMatchObject({
      code: 'COMMERCIAL.LEDGER_SOURCE_CONFLICT',
    });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.outbox).not.toHaveBeenCalled();
  });
  it('rejects an unverified or foreign source without writing money', async () => {
    const f = fixture();
    f.raw.mockResolvedValue([]);
    await expect(f.service.credit(source)).rejects.toMatchObject({
      code: 'COMMERCIAL.LEDGER_SOURCE_UNVERIFIED',
      retryable: false,
    });
    expect(f.create).not.toHaveBeenCalled();
  });
  it.each(['------------------------------------', 'invalid'])(
    'rejects malformed source ID %s before opening a worker transaction',
    async (sourceId) => {
      const f = fixture();
      await expect(
        f.service.credit({ ...source, sourceId }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.LEDGER_SOURCE_INVALID',
        retryable: false,
      });
      expect(f.db.withSystemJobContext).not.toHaveBeenCalled();
    },
  );
});
