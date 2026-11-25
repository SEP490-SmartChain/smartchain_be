import { Test } from '@nestjs/testing';
import { Prisma, type PayoutStatement } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal, AuthRole } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { BillingClock } from './billing-clock';
import { PayoutCommandService } from './payout-command.service';

const tenantId = '10120001-0000-4000-8000-000000000001';
const id = '10120002-0000-4000-8000-000000000001';
const lineId = '10120003-0000-4000-8000-000000000001';
const disputeId = '10120004-0000-4000-8000-000000000001';
const operationKey = '10120005-0000-4000-8000-000000000001';
const monday = new Date('2026-11-01T23:00:00Z');
const deadline = new Date('2026-11-03T17:00:00Z');
const wednesday = new Date('2026-11-04T02:00:00Z');
const command = { operationKey, version: 1 };
const money = (value: string) => new Prisma.Decimal(value);
function actor(role: AuthRole): AuthPrincipal {
  return {
    actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER_') ? tenantId : null,
    userId: id,
    sessionId: id,
    email: 'synthetic@example.test',
    roles: [role],
    permissions: [],
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
  };
}
const owner = actor('SELLER_OWNER'),
  accountant = actor('ORCA_ACCOUNTANT');
function statement(overrides: Partial<PayoutStatement> = {}): PayoutStatement {
  return {
    id,
    tenantId,
    version: 1,
    revision: 1,
    cycleKind: 'WEEKLY',
    pendingReconBatchCount: 0,
    status: 'DRAFT',
    periodStart: new Date('2026-10-26'),
    periodEnd: new Date('2026-11-02'),
    cutoffAt: monday,
    reviewDeadlineAt: deadline,
    eligibleAmountVnd: money('900'),
    openingBalanceVnd: money('0'),
    closingBalanceVnd: money('900'),
    approvedAmountVnd: null,
    confirmedAt: null,
    confirmedByUserId: null,
    approvedAt: null,
    approvedByPlatformUserId: null,
    sentAt: null,
    closedAt: null,
    createdAt: monday,
    updatedAt: monday,
    ...overrides,
  };
}
function line(amount = '1000', disputed = false) {
  return {
    id: lineId,
    tenantId,
    statementId: id,
    includedAmountVnd: money(amount),
    lineStatus: 'ELIGIBLE',
    orcaLedgerEntry: { entryType: 'COD_CREDIT', sourceType: 'SYNTHETIC' },
    orcaPayoutDisputePayoutLineId: disputed ? [{ id: disputeId }] : [],
  };
}
async function fixture(row = statement(), now = monday) {
  const tx = {
    $executeRaw: jest.fn(),
    payoutOperation: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    payoutStatement: {
      findFirst: jest.fn().mockResolvedValue(row),
      update: jest.fn(),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { approvedAmountVnd: money('0') } }),
    },
    payoutLine: {
      findFirst: jest.fn().mockResolvedValue(line()),
      findMany: jest.fn().mockResolvedValue([line()]),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    payoutDispute: {
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { disputedAmountVnd: money('0') } }),
      findFirst: jest.fn().mockResolvedValue({
        id: disputeId,
        status: 'OPEN',
        disputedAmountVnd: money('100'),
        orcaPayoutLine: line(),
      }),
      create: jest.fn(),
      update: jest.fn(),
    },
    sellerLedgerEntry: {
      aggregate: jest
        .fn()
        .mockResolvedValue({ _sum: { signedAmountVnd: money('900') } }),
      create: jest.fn(),
    },
    payoutTransfer: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    sellerContract: { findFirst: jest.fn().mockResolvedValue({ id }) },
    outboxEvent: { createMany: jest.fn() },
  };
  const db = {
    withOrcaActor: jest.fn(
      async (_context: unknown, run: (value: typeof tx) => Promise<unknown>) =>
        run(tx),
    ),
  };
  const clock = { now: jest.fn(() => now) };
  const artifacts = {
    putImmutable: jest.fn().mockResolvedValue('synthetic-hash'),
    evidenceHash: jest.fn().mockResolvedValue('synthetic-hash'),
  };
  const module = await Test.createTestingModule({
    providers: [
      PayoutCommandService,
      { provide: PrismaService, useValue: db },
      { provide: BillingClock, useValue: clock },
      { provide: PrivateArtifactStorage, useValue: artifacts },
    ],
  }).compile();
  return {
    tx,
    db,
    clock,
    artifacts,
    service: module.get(PayoutCommandService),
  };
}
function transfer() {
  return {
    ...command,
    amountVnd: '900',
    bankReference: 'SYNTHETIC-TRANSFER',
    evidenceKey: `tenants/${tenantId}/contracts/${id}/payout-${id}-${operationKey}.pdf`,
    transferredAt: wednesday.toISOString(),
  };
}

describe('PayoutCommandService', () => {
  it.each(['invalid', '2026-11-04', '2026-11-04T02:00:00'])(
    'rejects an ambiguous transfer timestamp %s before storage or money writes',
    async (transferredAt) => {
      const f = await fixture();
      await expect(
        f.service.pay(accountant, id, tenantId, {
          ...transfer(),
          transferredAt,
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.PAYOUT_TRANSFER_INVALID',
        category: 'VALIDATION',
      });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
      expect(f.artifacts.evidenceHash).not.toHaveBeenCalled();
      expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
    },
  );
  it.each(['confirm', 'dispute'] as const)(
    'rejects Seller Staff %s before opening a transaction',
    async (method) => {
      const f = await fixture();
      const pending =
        method === 'confirm'
          ? f.service.confirm(actor('SELLER_STAFF'), id, undefined, command)
          : f.service.dispute(actor('SELLER_STAFF'), id, lineId, undefined, {
              ...command,
              reason: 'Incorrect fee',
            });

      await expect(pending).rejects.toMatchObject({
        category: 'AUTHORIZATION',
        code: 'COMMERCIAL.PAYOUT_OWNER_REQUIRED',
      });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    },
  );
  it.each(['SELLER_OWNER', 'ORCA_ADMIN', 'OPS_DISPATCHER'] as AuthRole[])(
    'rejects financial approval by %s',
    async (role) => {
      const f = await fixture();

      await expect(
        f.service.approve(actor(role), id, tenantId, command),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    },
  );
  it('rejects an Owner targeting another seller', async () => {
    const f = await fixture();

    await expect(
      f.service.confirm(owner, id, id, command),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('sends a draft with its version receipt and event, without debiting money', async () => {
    const f = await fixture();

    await expect(
      f.service.send(accountant, id, tenantId, command),
    ).resolves.toEqual({ statementId: id, status: 'SENT', version: 2 });
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: { status: 'SENT', sentAt: monday, version: { increment: 1 } },
    });
    expect(f.tx.payoutOperation.create).toHaveBeenCalledTimes(1);
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ type: 'payout.sent', tenantId })],
    });
    expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
  });
  it('replays the same operation before stale-version checks without writes', async () => {
    const f = await fixture();
    const result = await f.service.send(accountant, id, tenantId, command);
    const receipt = f.tx.payoutOperation.create.mock.calls[0]?.[0];
    if (!receipt) throw new Error('Expected the initial durable receipt');
    f.tx.payoutOperation.findUnique.mockResolvedValue(receipt.data);
    f.tx.payoutStatement.update.mockClear();
    f.tx.payoutStatement.findFirst.mockClear();
    f.tx.payoutOperation.create.mockClear();
    f.tx.outboxEvent.createMany.mockClear();

    await expect(
      f.service.send(accountant, id, tenantId, command),
    ).resolves.toEqual(result);
    expect(f.tx.payoutStatement.findFirst).not.toHaveBeenCalled();
    expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
    expect(f.tx.payoutOperation.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
    await expect(
      f.service.send(accountant, id, tenantId, { ...command, version: 2 }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_OPERATION_CONFLICT' });
  });
  it.each([
    { row: null, code: 'PAYOUT_NOT_FOUND' },
    {
      row: statement({ cutoffAt: null }),
      code: 'PAYOUT_LEGACY_RECONCILIATION',
    },
    { row: statement({ version: 2 }), code: 'PAYOUT_VERSION_CONFLICT' },
  ])('rejects $code without any financial mutation', async ({ row, code }) => {
    const f = await fixture();
    f.tx.payoutStatement.findFirst.mockResolvedValue(row);

    await expect(
      f.service.send(accountant, id, tenantId, command),
    ).rejects.toMatchObject({ code: `COMMERCIAL.${code}` });
    expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
    expect(f.tx.payoutOperation.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('rejects a damaged stored receipt rather than reexecuting the decision', async () => {
    const f = await fixture();
    await f.service.send(accountant, id, tenantId, command);
    const receipt = f.tx.payoutOperation.create.mock.calls[0]?.[0];
    if (!receipt) throw new Error('Expected the durable receipt');
    f.tx.payoutOperation.findUnique.mockResolvedValue({
      ...receipt.data,
      result: [],
    });
    f.tx.payoutStatement.update.mockClear();

    await expect(
      f.service.send(accountant, id, tenantId, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_OPERATION_INVALID' });
    expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
  });
  it('rejects sending or confirming at the exclusive Wednesday deadline', async () => {
    const f = await fixture(statement(), deadline);
    await expect(
      f.service.send(accountant, id, tenantId, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_REVIEW_CLOSED' });
    f.tx.payoutStatement.findFirst.mockResolvedValue(
      statement({ status: 'SENT' }),
    );
    await expect(
      f.service.confirm(owner, id, undefined, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_REVIEW_CLOSED' });
    expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
  });
  it('confirms a sent statement with the authenticated Owner identity', async () => {
    const f = await fixture(statement({ status: 'SENT' }));

    await expect(
      f.service.confirm(owner, id, undefined, command),
    ).resolves.toMatchObject({ status: 'CONFIRMED', version: 2 });
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({
        confirmedByUserId: owner.userId,
        confirmedAt: monday,
      }),
    });
  });
  it('creates a full-line dispute without rewriting the reviewed amount', async () => {
    const f = await fixture(statement({ status: 'SENT' }));

    await expect(
      f.service.dispute(owner, id, lineId, undefined, {
        ...command,
        reason: ' Incorrect fee ',
      }),
    ).resolves.toMatchObject({
      status: 'SENT',
      version: 2,
      disputeId: expect.any(String),
    });
    expect(f.tx.payoutDispute.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        payoutLineId: lineId,
        reason: 'Incorrect fee',
        disputedAmountVnd: money('1000'),
      }),
    });
    expect(f.tx.payoutLine.update).not.toHaveBeenCalled();
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: { version: { increment: 1 } },
    });
    expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
  });
  it.each(['short', 'missing', 'open', 'late'] as const)(
    'rejects a %s dispute without a receipt or money change',
    async (scenario) => {
      const f = await fixture(
        statement({ status: 'SENT' }),
        scenario === 'late' ? deadline : monday,
      );
      if (scenario === 'missing')
        f.tx.payoutLine.findFirst.mockResolvedValue(null);
      if (scenario === 'open')
        f.tx.payoutLine.findFirst.mockResolvedValue(line('1000', true));
      const code = {
        short: 'PAYOUT_REASON_REQUIRED',
        missing: 'PAYOUT_LINE_NOT_FOUND',
        open: 'PAYOUT_LINE_ALREADY_DISPUTED',
        late: 'PAYOUT_REVIEW_CLOSED',
      }[scenario];

      await expect(
        f.service.dispute(owner, id, lineId, undefined, {
          ...command,
          reason: scenario === 'short' ? '  x ' : 'Incorrect fee',
        }),
      ).rejects.toMatchObject({ code: `COMMERCIAL.${code}` });
      expect(f.tx.payoutDispute.create).not.toHaveBeenCalled();
      expect(f.tx.payoutOperation.create).not.toHaveBeenCalled();
    },
  );
  it.each(['2026-11-03T16:59:59Z', '2026-11-08T23:00:00Z'])(
    'rejects approval outside the Wednesday to Monday cutoff window at %s',
    async (time) => {
      const f = await fixture(
        statement({ status: 'CONFIRMED' }),
        new Date(time),
      );

      await expect(
        f.service.approve(accountant, id, tenantId, command),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_APPROVAL_NOT_DUE' });
      expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
      expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
    },
  );
  it('allows approval on Vietnam Wednesday even when UTC is still Tuesday', async () => {
    const f = await fixture(statement({ status: 'CONFIRMED' }), deadline);

    await expect(
      f.service.approve(accountant, id, tenantId, command),
    ).resolves.toMatchObject({ status: 'APPROVED' });
    expect(f.tx.payoutTransfer.create).not.toHaveBeenCalled();
    expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
  });
  it('caps approval by frozen eligibility, disputed credits and existing reservations', async () => {
    const f = await fixture(statement({ status: 'AUTO_CONFIRMED' }), wednesday);
    f.tx.payoutLine.findMany.mockResolvedValue([
      line('100', true),
      { ...line('-50', true), id: id },
      { ...line('950'), id: disputeId },
    ]);
    f.tx.payoutStatement.aggregate.mockResolvedValue({
      _sum: { approvedAmountVnd: money('200') },
    });
    f.tx.payoutDispute.aggregate.mockResolvedValue({
      _sum: { disputedAmountVnd: money('100') },
    });

    await expect(
      f.service.approve(accountant, id, tenantId, command),
    ).resolves.toMatchObject({ status: 'APPROVED', version: 2 });
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({ approvedAmountVnd: money('600') }),
    });
    expect(f.tx.payoutLine.update).toHaveBeenCalledWith({
      where: { id: lineId },
      data: { lineStatus: 'DEFERRED' },
    });
    expect(f.tx.payoutLine.update).toHaveBeenCalledWith({
      where: { id: disputeId },
      data: { lineStatus: 'CONFIRMED' },
    });
    expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
  });
  it('does not use disputed COD to fund fees when it is the only remaining balance', async () => {
    const f = await fixture(
      statement({ status: 'CONFIRMED', eligibleAmountVnd: money('100') }),
      wednesday,
    );
    f.tx.payoutLine.findMany.mockResolvedValue([
      line('100', true),
      { ...line('900'), id: disputeId },
      { ...line('-900'), id },
    ]);
    f.tx.sellerLedgerEntry.aggregate.mockResolvedValue({
      _sum: { signedAmountVnd: money('100') },
    });
    await f.service.approve(accountant, id, tenantId, command);
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({
        status: 'CLOSED',
        approvedAmountVnd: money('0'),
      }),
    });
    expect(f.tx.payoutLine.update).toHaveBeenCalledWith({
      where: { id: lineId },
      data: { lineStatus: 'DEFERRED' },
    });
  });
  it('reserves unresolved credits from earlier statements before approving a new payout', async () => {
    const f = await fixture(statement({ status: 'CONFIRMED' }), wednesday);
    f.tx.payoutDispute.aggregate.mockResolvedValue({
      _sum: { disputedAmountVnd: money('100') },
    });
    f.tx.sellerLedgerEntry.aggregate.mockResolvedValue({
      _sum: { signedAmountVnd: money('150') },
    });
    await f.service.approve(accountant, id, tenantId, command);
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({ approvedAmountVnd: money('50') }),
    });
  });
  it('cannot substitute a bank overpayment for disputed COD proceeds', async () => {
    const f = await fixture(statement({ status: 'AUTO_CONFIRMED' }), wednesday);
    f.tx.payoutLine.findMany.mockResolvedValue([
      line('1000', true),
      {
        ...line('1000'),
        id,
        orcaLedgerEntry: { entryType: 'PAYMENT', sourceType: 'BANK_RECEIPT' },
      },
    ]);
    await f.service.approve(accountant, id, tenantId, command);
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({
        status: 'CLOSED',
        approvedAmountVnd: money('0'),
      }),
    });
    expect(f.tx.payoutTransfer.create).not.toHaveBeenCalled();
  });
  it('closes a nonpositive payout and defers lines without making a transfer', async () => {
    const f = await fixture(statement({ status: 'CONFIRMED' }), wednesday);
    f.tx.sellerLedgerEntry.aggregate.mockResolvedValue({
      _sum: { signedAmountVnd: money('-100') },
    });

    await expect(
      f.service.approve(accountant, id, tenantId, command),
    ).resolves.toMatchObject({ status: 'CLOSED' });
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({
        approvedAmountVnd: money('0'),
        closedAt: wednesday,
      }),
    });
    expect(f.tx.payoutTransfer.create).not.toHaveBeenCalled();
  });
  it.each(['100', '0'])(
    'resolves a deferred dispute with adjustment %s preserving the original line',
    async (adjustmentVnd) => {
      const f = await fixture(statement({ status: 'PAID' }), wednesday);

      await expect(
        f.service.resolve(accountant, id, disputeId, tenantId, {
          ...command,
          adjustmentVnd,
          reason: 'Verified correction',
        }),
      ).resolves.toMatchObject({ status: 'PAID', disputeId });
      expect(f.tx.payoutDispute.update).toHaveBeenCalledWith({
        where: { id: disputeId },
        data: expect.objectContaining({
          status: adjustmentVnd === '0' ? 'REJECTED' : 'RESOLVED',
          resolutionReason: 'Verified correction',
          resolvedByPlatformUserId: accountant.userId,
        }),
      });
      expect(f.tx.sellerLedgerEntry.create).toHaveBeenCalledTimes(
        adjustmentVnd === '0' ? 0 : 1,
      );
      expect(f.tx.payoutLine.update).not.toHaveBeenCalled();
    },
  );
  it.each(['amount', 'open-statement', 'missing'] as const)(
    'rejects resolution with %s before crediting money',
    async (scenario) => {
      const f = await fixture(
        statement({ status: scenario === 'open-statement' ? 'SENT' : 'PAID' }),
      );
      if (scenario === 'missing')
        f.tx.payoutDispute.findFirst.mockResolvedValue(null);
      const code = {
        amount: 'PAYOUT_ADJUSTMENT_INVALID',
        'open-statement': 'PAYOUT_DISPUTE_DEFER_FIRST',
        missing: 'PAYOUT_DISPUTE_NOT_OPEN',
      }[scenario];

      await expect(
        f.service.resolve(accountant, id, disputeId, tenantId, {
          ...command,
          adjustmentVnd: '101',
          reason: 'Verified correction',
        }),
      ).rejects.toMatchObject({ code: `COMMERCIAL.${code}` });
      expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
      expect(f.tx.payoutDispute.update).not.toHaveBeenCalled();
    },
  );
  it('uploads a PDF privately under the authenticated statement scope', async () => {
    const f = await fixture(statement({ status: 'APPROVED' }));
    const bytes = Buffer.from('%PDF-1.4\nSynthetic transfer evidence');

    const result = await f.service.uploadEvidence(
      accountant,
      id,
      tenantId,
      bytes,
    );
    expect(result).toEqual({
      evidenceKey: expect.stringMatching(
        new RegExp(`^tenants/${tenantId}/contracts/${id}/payout-${id}-`),
      ),
      sha256: 'synthetic-hash',
    });
    expect(f.artifacts.putImmutable).toHaveBeenCalledWith(
      result.evidenceKey,
      bytes,
      'application/pdf',
    );
  });
  it.each(['file', 'statement', 'contract'] as const)(
    'rejects invalid upload %s before writing private storage',
    async (scenario) => {
      const f = await fixture();
      if (scenario === 'statement')
        f.tx.payoutStatement.findFirst.mockResolvedValue(null);
      if (scenario === 'contract')
        f.tx.sellerContract.findFirst.mockResolvedValue(null);

      await expect(
        f.service.uploadEvidence(
          accountant,
          id,
          tenantId,
          Buffer.from(scenario === 'file' ? 'bad' : '%PDF-1.4'),
        ),
      ).rejects.toMatchObject({
        code: `COMMERCIAL.${{ file: 'PDF_REQUIRED', statement: 'PAYOUT_NOT_APPROVED', contract: 'CONTRACT_NOT_FOUND' }[scenario]}`,
      });
      expect(f.artifacts.putImmutable).not.toHaveBeenCalled();
    },
  );
  it('records exactly one transfer, payout debit and paid statement after actual remittance', async () => {
    const f = await fixture(
      statement({
        status: 'APPROVED',
        approvedAt: deadline,
        approvedAmountVnd: money('900'),
      }),
      wednesday,
    );

    await expect(
      f.service.pay(accountant, id, tenantId, transfer()),
    ).resolves.toMatchObject({
      status: 'PAID',
      version: 2,
      transferId: expect.any(String),
    });
    expect(f.artifacts.evidenceHash).toHaveBeenCalledWith(
      transfer().evidenceKey,
    );
    expect(f.tx.sellerLedgerEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        entryType: 'PAYOUT',
        signedAmountVnd: money('-900'),
        componentKey: 'WEEKLY',
      }),
    });
    expect(f.tx.payoutTransfer.create).toHaveBeenCalledTimes(1);
    expect(f.tx.payoutLine.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { lineStatus: 'PAID' } }),
    );
    expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
      where: { id },
      data: expect.objectContaining({
        status: 'PAID',
        version: { increment: 1 },
      }),
    });
  });
  it('records a Thursday transfer as late after an approved Wednesday statement', async () => {
    const thursday = new Date('2026-11-05T02:00:00Z');
    const f = await fixture(
      statement({
        status: 'APPROVED',
        approvedAt: wednesday,
        approvedAmountVnd: money('900'),
      }),
      thursday,
    );

    await f.service.pay(accountant, id, tenantId, {
      ...transfer(),
      transferredAt: thursday.toISOString(),
    });

    expect(f.tx.payoutTransfer.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ isLate: true, confirmedAt: thursday }),
    });
  });
  it('allows Thursday approval before the following Monday cutoff', async () => {
    const f = await fixture(
      statement({ status: 'CONFIRMED' }),
      new Date('2026-11-05T02:00:00Z'),
    );

    await expect(
      f.service.approve(accountant, id, tenantId, command),
    ).resolves.toMatchObject({ status: 'APPROVED' });
  });
  it.each(['evidence', 'amount', 'future', 'bank-reference'] as const)(
    'rejects a mismatched transfer %s without a payout debit',
    async (scenario) => {
      const f = await fixture(
        statement({
          status: 'APPROVED',
          approvedAt: deadline,
          approvedAmountVnd: money('900'),
        }),
        wednesday,
      );
      if (scenario === 'bank-reference')
        f.tx.payoutTransfer.findUnique.mockResolvedValue({ id });
      const payload = {
        ...transfer(),
        ...(scenario === 'evidence'
          ? { evidenceKey: `tenants/${id}/wrong.pdf` }
          : {}),
        ...(scenario === 'amount' ? { amountVnd: '899' } : {}),
        ...(scenario === 'future'
          ? { transferredAt: '2026-11-04T03:00:00Z' }
          : {}),
      };

      await expect(
        f.service.pay(accountant, id, tenantId, payload),
      ).rejects.toMatchObject({
        code: `COMMERCIAL.${scenario === 'evidence' ? 'PAYOUT_EVIDENCE_INVALID' : scenario === 'bank-reference' ? 'PAYOUT_BANK_REFERENCE_CONFLICT' : 'PAYOUT_TRANSFER_INVALID'}`,
      });
      expect(f.tx.payoutTransfer.create).not.toHaveBeenCalled();
      expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
    },
  );
  it('replays paid remittance without depending on storage availability or debiting twice', async () => {
    const f = await fixture(
      statement({
        status: 'APPROVED',
        approvedAt: deadline,
        approvedAmountVnd: money('900'),
      }),
      wednesday,
    );
    const result = await f.service.pay(accountant, id, tenantId, transfer());
    const receipt = f.tx.payoutOperation.create.mock.calls[0]?.[0];
    if (!receipt) throw new Error('Expected a transfer receipt');
    f.tx.payoutOperation.findUnique.mockResolvedValue(receipt.data);
    f.tx.sellerLedgerEntry.create.mockClear();
    f.artifacts.evidenceHash.mockClear();

    await expect(
      f.service.pay(accountant, id, tenantId, transfer()),
    ).resolves.toEqual(result);
    expect(f.artifacts.evidenceHash).not.toHaveBeenCalled();
    expect(f.tx.sellerLedgerEntry.create).not.toHaveBeenCalled();
  });

  describe('on-demand statements', () => {
    const tuesday = new Date('2026-11-03T03:00:00Z');
    const onDemand = (overrides: Partial<PayoutStatement> = {}) =>
      statement({
        cycleKind: 'ON_DEMAND',
        cutoffAt: monday,
        reviewDeadlineAt: new Date('2026-11-09T03:00:00Z'),
        ...overrides,
      });

    it('approves right after the Seller confirms, without waiting for Wednesday', async () => {
      const f = await fixture(
        onDemand({ status: 'CONFIRMED', confirmedAt: tuesday }),
        tuesday,
      );

      await expect(
        f.service.approve(accountant, id, tenantId, command),
      ).resolves.toMatchObject({ status: 'APPROVED' });
      expect(f.tx.payoutStatement.update).toHaveBeenCalledWith({
        where: { id },
        data: expect.objectContaining({
          status: 'APPROVED',
          approvedAt: tuesday,
        }),
      });
    });

    it('rejects with COMMERCIAL.PAYOUT_APPROVAL_NOT_DUE before the Seller confirms', async () => {
      const f = await fixture(onDemand({ status: 'SENT' }), tuesday);

      await expect(
        f.service.approve(accountant, id, tenantId, command),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_APPROVAL_NOT_DUE' });
      expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
    });

    it('rejects with COMMERCIAL.PAYOUT_APPROVAL_NOT_DUE for an auto-confirmed statement', async () => {
      const f = await fixture(onDemand({ status: 'AUTO_CONFIRMED' }), tuesday);

      await expect(
        f.service.approve(accountant, id, tenantId, command),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_APPROVAL_NOT_DUE' });
      expect(f.tx.payoutStatement.update).not.toHaveBeenCalled();
    });

    it('records the transfer right after approval and never marks it late', async () => {
      const f = await fixture(
        onDemand({
          status: 'APPROVED',
          confirmedAt: tuesday,
          approvedAt: tuesday,
          approvedAmountVnd: money('900'),
        }),
        tuesday,
      );

      await expect(
        f.service.pay(accountant, id, tenantId, {
          ...transfer(),
          transferredAt: tuesday.toISOString(),
        }),
      ).resolves.toMatchObject({ status: 'PAID' });
      expect(f.tx.payoutTransfer.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ isLate: false, confirmedAt: tuesday }),
      });
    });

    it('rejects with COMMERCIAL.PAYOUT_TRANSFER_INVALID for a transfer before approval', async () => {
      const f = await fixture(
        onDemand({
          status: 'APPROVED',
          approvedAt: tuesday,
          approvedAmountVnd: money('900'),
        }),
        tuesday,
      );

      await expect(
        f.service.pay(accountant, id, tenantId, {
          ...transfer(),
          transferredAt: new Date(tuesday.getTime() - 60000).toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_TRANSFER_INVALID' });
      expect(f.tx.payoutTransfer.create).not.toHaveBeenCalled();
    });
  });
});
