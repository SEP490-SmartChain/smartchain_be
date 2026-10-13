import { ConfigService } from '@nestjs/config';
import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';

import { PrismaService } from '@smartchain/db';
import type { AuthPrincipal } from '@smartchain/iam';
import { PrivateArtifactStorage } from '@smartchain/uploads';

import type { BankReceiptDto } from '../dto/commercial.dto';
import { BankReceiptService } from './bank-receipt.service';

const tenantId = '99000001-0000-4000-8000-000000000001';
const contractId = '99000002-0000-4000-8000-000000000001';
const invoiceId = '99000003-0000-4000-8000-000000000001';
const actor: AuthPrincipal = {
  userId: '99000004-0000-4000-8000-000000000001',
  tenantId: null,
  sessionId: '99000005-0000-4000-8000-000000000001',
  actorScope: 'PLATFORM',
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  email: 'accountant@example.test',
  fullName: 'Accountant',
  phone: null,
  avatarUrl: null,
};
const input: BankReceiptDto = {
  operationKey: '99000006-0000-4000-8000-000000000001',
  bankReference: 'SYNTHETIC-BANK-1',
  amountVnd: '7000000',
  receivedAt: '2026-01-01T00:00:00Z',
  evidenceKey: `tenants/${tenantId}/contracts/${contractId}/bank-evidence-99000007-0000-4000-8000-000000000001.pdf`,
};
function fixture() {
  let existing: unknown = null;
  let notification: unknown = null;
  const allocations: Prisma.PaymentAllocationUncheckedCreateInput[] = [],
    ledger: Prisma.SellerLedgerEntryUncheckedCreateInput[] = [];
  const invoice = {
    id: invoiceId,
    tenantId,
    contractId,
    status: 'ISSUED',
    documentType: 'ONBOARDING',
  };
  const tx = {
    $queryRaw: jest.fn(async () => []),
    invoice: { findFirst: jest.fn(async () => invoice) },
    paymentNotification: {
      findUnique: jest.fn(async () => notification),
      create: jest.fn(async () => ({})),
    },
    paymentTransaction: {
      findFirst: jest.fn(async () => existing),
      create: jest.fn(async () => ({})),
    },
    paymentObligation: {
      findMany: jest.fn(async () => [
        {
          id: 'fee',
          purpose: 'PLAN_FEE',
          amountDueVnd: new Prisma.Decimal('4000000'),
          orcaPaymentAllocationPaymentObligationId: [],
        },
        {
          id: 'deposit',
          purpose: 'DEPOSIT',
          amountDueVnd: new Prisma.Decimal('3000000'),
          orcaPaymentAllocationPaymentObligationId: [],
        },
      ]),
      update: jest.fn(async () => ({})),
    },
    paymentAllocation: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: Prisma.PaymentAllocationUncheckedCreateInput;
        }) => {
          allocations.push(data);
          return {};
        },
      ),
    },
    sellerLedgerEntry: {
      create: jest.fn(
        async ({
          data,
        }: {
          data: Prisma.SellerLedgerEntryUncheckedCreateInput;
        }) => {
          ledger.push(data);
          return {};
        },
      ),
    },
    tenant: {
      findUnique: jest.fn(async () => ({
        status: 'ACTIVE',
        serviceStatus: 'SUSPENDED',
        currentContractId: contractId,
        deletedAt: null,
      })),
      update: jest.fn(),
    },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const prisma = {
    withOrcaActor: jest.fn(
      async (
        _ctx: unknown,
        work: (tx: PrismaTypes.TransactionClient) => Promise<unknown>,
      ) => work(tx as unknown as PrismaTypes.TransactionClient),
    ),
  };
  const storage = {
    evidenceHash: jest.fn(async () => 'a'.repeat(64)),
    putImmutable: jest.fn(),
  };
  const service = new BankReceiptService(
    prisma as unknown as PrismaService,
    storage as unknown as PrivateArtifactStorage,
    new ConfigService({
      BANK_MERCHANT_REF: ' TEST-ACCOUNT ',
      NODE_ENV: 'test',
    }),
  );
  return {
    service,
    tx,
    prisma,
    storage,
    allocations,
    ledger,
    setExisting: (value: unknown) => {
      existing = value;
    },
    setNotification: (value: unknown) => {
      notification = value;
    },
  };
}

describe('onboarding bank receipt', () => {
  it('allocates fee and deposit separately and does not reactivate an Admin suspension', async () => {
    const f = fixture();
    const result = await f.service.post(actor, tenantId, invoiceId, input);
    expect(result).toMatchObject({
      unallocatedVnd: '0',
      serviceActivated: false,
    });
    expect(
      f.allocations.map((row) => [
        row.paymentObligationId,
        new Prisma.Decimal(row.amountVnd.toString()).toFixed(0),
      ]),
    ).toEqual([
      ['fee', '4000000'],
      ['deposit', '3000000'],
    ]);
    expect(
      f.ledger.map((row) => [
        row.accountKind,
        new Prisma.Decimal(row.signedAmountVnd.toString()).toFixed(0),
      ]),
    ).toEqual([
      ['DEPOSIT', '3000000'],
      ['OPERATING', '4000000'],
    ]);
    expect(f.tx.tenant.update).not.toHaveBeenCalled();
    expect(f.tx.paymentTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'VERIFIED',
        merchantRef: 'TEST-ACCOUNT',
        verifiedByPlatformUserId: actor.userId,
      }),
    });
    const persisted = JSON.stringify(
      f.tx.paymentNotification.create.mock.calls,
    );
    expect(persisted).not.toContain(input.bankReference);
    expect(persisted).toContain('bankReferenceHash');
  });
  it('caps purpose allocations and explicitly reports excess instead of filling the deposit twice', async () => {
    const f = fixture();
    const result = await f.service.post(actor, tenantId, invoiceId, {
      ...input,
      amountVnd: '8000000',
    });
    expect(result.unallocatedVnd).toBe('1000000');
    expect(f.allocations).toHaveLength(2);
    expect(
      f.ledger.map((row) => [
        row.accountKind,
        new Prisma.Decimal(row.signedAmountVnd.toString()).toFixed(0),
      ]),
    ).toEqual([
      ['DEPOSIT', '3000000'],
      ['OPERATING', '5000000'],
    ]);
  });
  it('posts a partial fee without making the deposit satisfied', async () => {
    const f = fixture();
    const result = await f.service.post(actor, tenantId, invoiceId, {
      ...input,
      amountVnd: '2000000',
    });
    expect(result.serviceActivated).toBe(false);
    expect(f.allocations.map((row) => row.paymentObligationId)).toEqual([
      'fee',
    ]);
    expect(f.tx.paymentObligation.update).toHaveBeenCalledWith({
      where: { id: 'fee' },
      data: { status: 'PARTIAL' },
    });
    expect(f.ledger.map((row) => row.accountKind)).toEqual(['OPERATING']);
  });
  it('replays an already verified bank reference without appending another allocation or ledger effect', async () => {
    const f = fixture();
    f.setExisting({
      id: input.operationKey,
      tenantId,
      amountVnd: new Prisma.Decimal('7000000'),
      bankReference: input.bankReference,
      evidenceKey: input.evidenceKey,
      status: 'VERIFIED',
      orcaPaymentAllocationPaymentTransactionId: [
        {
          amountVnd: new Prisma.Decimal('4000000'),
          orcaPaymentObligation: { invoiceId },
        },
        {
          amountVnd: new Prisma.Decimal('3000000'),
          orcaPaymentObligation: { invoiceId },
        },
      ],
    });
    await expect(
      f.service.post(actor, tenantId, invoiceId, input),
    ).resolves.toEqual({
      receiptId: input.operationKey,
      unallocatedVnd: '0',
      serviceActivated: false,
    });
    expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
    expect(f.allocations).toHaveLength(0);
    expect(f.ledger).toHaveLength(0);
  });
  it('rejects reuse of an operation reference with different financial content', async () => {
    const f = fixture();
    f.setNotification({ payloadHash: 'different-payload' });
    await expect(
      f.service.post(actor, tenantId, invoiceId, input),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.RECEIPT_REPLAY_CONFLICT' });
    expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
    expect(f.ledger).toHaveLength(0);
  });
  it('rejects foreign-contract evidence before opening storage or posting money', async () => {
    const f = fixture();
    await expect(
      f.service.post(actor, tenantId, invoiceId, {
        ...input,
        evidenceKey: input.evidenceKey.replace(
          contractId,
          '99000002-0000-4000-8000-000000000002',
        ),
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.EVIDENCE_SCOPE_MISMATCH' });
    expect(f.storage.evidenceHash).not.toHaveBeenCalled();
    expect(f.tx.paymentTransaction.create).not.toHaveBeenCalled();
  });
  it.each(['invalid-date', '2999-01-01T00:00:00Z'])(
    'rejects an invalid bank date %s before persistence',
    async (receivedAt) => {
      const f = fixture();
      await expect(
        f.service.post(actor, tenantId, invoiceId, { ...input, receivedAt }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.RECEIPT_DATE_INVALID' });
      expect(f.prisma.withOrcaActor).not.toHaveBeenCalled();
    },
  );
  it('rejects blank bank references before persistence', async () => {
    const f = fixture();
    await expect(
      f.service.post(actor, tenantId, invoiceId, {
        ...input,
        bankReference: ' ',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.RECEIPT_REFERENCE_REQUIRED' });
    expect(f.prisma.withOrcaActor).not.toHaveBeenCalled();
  });
  it('does not let Admin or Owner verify a bank receipt', async () => {
    const f = fixture();
    await expect(
      f.service.post(
        { ...actor, roles: ['ORCA_ADMIN'] },
        tenantId,
        invoiceId,
        input,
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.ACCOUNTANT_REQUIRED' });
    expect(f.prisma.withOrcaActor).not.toHaveBeenCalled();
  });
  it('maps a racing financial effect duplicate to a safe conflict', async () => {
    const f = fixture();
    // Preflight must still return the owned invoice contract.
    f.prisma.withOrcaActor.mockReset();
    f.prisma.withOrcaActor
      .mockResolvedValueOnce({ contractId })
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Synthetic unique constraint',
          { code: 'P2002', clientVersion: 'test' },
        ),
      );
    await expect(
      f.service.post(actor, tenantId, invoiceId, input),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.RECEIPT_REPLAY_CONFLICT' });
  });
});
