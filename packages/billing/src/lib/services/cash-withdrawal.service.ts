import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type SellerPayoutAccount } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { cashWithdrawalBalance } from '../domain/cash-withdrawal-balance';
import { commercialError } from '../domain/commercial.errors';
import type {
  CashWithdrawalDecisionDto,
  CashWithdrawalTransferDto,
  CashWithdrawalViewDto,
  PayoutAccountDecisionDto,
  PayoutAccountViewDto,
  RegisterPayoutAccountDto,
  RequestCashWithdrawalDto,
} from '../dto/cash-withdrawal.dto';
import { BillingClock } from './billing-clock';
import { ledgerSeller } from './ledger-query.service';

const PAGE_SIZE = 30;
const bankFields = {
  bankName: true,
  accountHolder: true,
  accountNumber: true,
} as const;
const withBank = { bankAccount: { select: bankFields } } as const;
type Withdrawal = Prisma.SellerCashWithdrawalGetPayload<{
  include: typeof withBank;
}>;
const holding = ['REQUESTED', 'APPROVED'] as const;

function accountView(
  row: SellerPayoutAccount,
  reveal = false,
): PayoutAccountViewDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    bankName: row.bankName,
    accountHolder: row.accountHolder,
    accountLast4: row.accountNumber.slice(-4),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    ...(reveal ? { accountNumber: row.accountNumber } : {}),
  };
}

function withdrawalView(
  row: Withdrawal,
  accountantId?: string,
): CashWithdrawalViewDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    bankAccountId: row.bankAccountId,
    bankName: row.bankAccount.bankName,
    accountHolder: row.bankAccount.accountHolder,
    accountLast4: row.bankAccount.accountNumber.slice(-4),
    amountVnd: row.amountVnd.toFixed(0),
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    approvedAt: row.approvedAt?.toISOString() ?? null,
    canRecordTransfer:
      row.status === 'APPROVED' &&
      row.approvedByPlatformUserId === accountantId,
    transferredAt: row.transferredAt?.toISOString() ?? null,
    bankReference: row.bankReference,
    reason: row.reason,
  };
}

function requireRole(
  actor: AuthPrincipal,
  role: 'SELLER_OWNER' | 'ORCA_ACCOUNTANT',
) {
  if (
    actor.actorScope !== (role === 'SELLER_OWNER' ? 'TENANT' : 'PLATFORM') ||
    !actor.roles.includes(role)
  )
    throw commercialError(
      'CASH_WITHDRAWAL_SCOPE',
      'This role cannot perform the withdrawal action.',
      'AUTHORIZATION',
    );
}

function notFound() {
  return commercialError(
    'CASH_WITHDRAWAL_NOT_FOUND',
    'The withdrawal or bank account is unavailable.',
    'NOT_FOUND',
  );
}

function invalidState() {
  return commercialError(
    'CASH_WITHDRAWAL_STATE',
    'Reload the current withdrawal or bank account status.',
  );
}

function requireApprovingAccountant(row: Withdrawal, actor: AuthPrincipal) {
  if (row.approvedByPlatformUserId !== actor.userId) {
    throw commercialError(
      'CASH_WITHDRAWAL_ASSIGNEE',
      'The Accountant who approved this request handles its bank transfer.',
      'AUTHORIZATION',
    );
  }
}

@Injectable()
export class CashWithdrawalService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
    private readonly artifacts: PrivateArtifactStorage,
  ) {}

  private async lock(tx: Prisma.TransactionClient, tenantId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId}, 0))`;
  }

  private async lockForWrite(tx: Prisma.TransactionClient, tenantId: string) {
    // Match the tenant-before-finance lock order of bank receipts and closeout.
    const [row] = await tx.$queryRaw<{ locked: boolean }[]>`
      SELECT orca_cash_withdrawal_lock_tenant(${tenantId}::uuid) AS locked
    `;
    if (!row?.locked) throw notFound();
    await this.lock(tx, tenantId);
  }

  private async balance(
    tx: Prisma.TransactionClient,
    tenantId: string,
    excludeId?: string,
  ) {
    const [amounts] = await tx.$queryRaw<
      {
        operating: Prisma.Decimal;
        proceeds: Prisma.Decimal;
        reserved: Prisma.Decimal;
        disputed: Prisma.Decimal;
      }[]
    >`
      WITH entries AS (
        SELECT id, entry_type, source_type, signed_amount_vnd
        FROM seller_ledger_entries WHERE tenant_id = ${tenantId}::uuid AND account_kind = 'OPERATING'
      ), disputed AS (
        SELECT d.disputed_amount_vnd FROM payout_disputes d
        JOIN payout_lines l ON l.tenant_id = d.tenant_id AND l.id = d.payout_line_id
        WHERE d.tenant_id = ${tenantId}::uuid AND d.status = 'OPEN' AND l.included_amount_vnd > 0
      )
      SELECT COALESCE((SELECT sum(signed_amount_vnd) FROM entries), 0) AS operating,
        COALESCE((SELECT sum(e.signed_amount_vnd) FROM entries e WHERE
          (e.entry_type = 'PAYOUT' AND e.source_type IN ('CASH_WITHDRAWAL', 'CLOSEOUT_TRANSFER')) OR (
            e.signed_amount_vnd > 0 AND (e.entry_type IN ('COD_CREDIT', 'CLAIM_CREDIT') OR
              (e.entry_type = 'ADJUST' AND e.source_type IN ('PAYOUT_DISPUTE', 'APPROVED_FEE_CORRECTION', 'CARRIER_DISPUTE')))
            AND NOT EXISTS (SELECT 1 FROM payout_lines l WHERE l.tenant_id = ${tenantId}::uuid
              AND l.ledger_entry_id = e.id AND l.line_status = 'PAID')
          )), 0) AS proceeds,
        COALESCE((SELECT sum(amount_vnd) FROM seller_cash_withdrawals WHERE tenant_id = ${tenantId}::uuid
          AND status IN ('REQUESTED', 'APPROVED') AND id IS DISTINCT FROM ${excludeId ?? null}::uuid), 0)
        + COALESCE((SELECT sum(approved_amount_vnd) FROM payout_statements WHERE tenant_id = ${tenantId}::uuid
          AND status = 'APPROVED'), 0) AS reserved,
        COALESCE((SELECT sum(disputed_amount_vnd) FROM disputed), 0) AS disputed
    `;
    if (!amounts) throw new Error('Withdrawal balance query returned no row.');
    return cashWithdrawalBalance(
      amounts.operating,
      amounts.proceeds,
      amounts.reserved,
      amounts.disputed,
    );
  }

  private async rows(
    tx: Prisma.TransactionClient,
    tenantId?: string,
    cursor?: string,
    accountantId?: string,
  ) {
    const scope = tenantId ? { tenantId } : { status: { in: [...holding] } };
    const anchor = cursor
      ? await tx.sellerCashWithdrawal.findFirst({
          where: { id: cursor, ...(tenantId ? { tenantId } : {}) },
          select: { id: true },
        })
      : null;
    if (cursor && !anchor) throw notFound();
    const requests = await tx.sellerCashWithdrawal.findMany({
      where: scope,
      ...(anchor ? { cursor: { id: anchor.id }, skip: 1 } : {}),
      take: PAGE_SIZE + 1,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: withBank,
    });
    const accounts = await tx.sellerPayoutAccount.findMany({
      where: tenantId
        ? { tenantId, status: { not: 'REJECTED' } }
        : { status: 'PENDING' },
      take: tenantId ? 30 : PAGE_SIZE,
      orderBy: tenantId
        ? [{ createdAt: 'desc' }, { id: 'desc' }]
        : [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return {
      accounts: accounts.map((account) => accountView(account)),
      requests: requests
        .slice(0, PAGE_SIZE)
        .map((row) => withdrawalView(row, accountantId)),
      nextCursor:
        requests.length > PAGE_SIZE
          ? (requests[PAGE_SIZE - 1]?.id ?? null)
          : null,
    };
  }

  workspace(actor: AuthPrincipal, cursor?: string) {
    requireRole(actor, 'SELLER_OWNER');
    const tenantId = ledgerSeller(actor);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        await this.lock(tx, tenantId);
        return {
          ...(await this.rows(tx, tenantId, cursor)),
          ...(await this.balance(tx, tenantId)),
        };
      },
    );
  }

  queue(actor: AuthPrincipal, cursor?: string) {
    requireRole(actor, 'ORCA_ACCOUNTANT');
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read'),
      (tx) => this.rows(tx, undefined, cursor, actor.userId),
    );
  }

  account(
    actor: AuthPrincipal,
    id: string,
    target?: string,
    withdrawalId?: string,
  ) {
    requireRole(actor, 'ORCA_ACCOUNTANT');
    const tenantId = ledgerSeller(actor, target);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const row = await tx.sellerPayoutAccount.findFirst({
          where: { id, tenantId },
        });
        if (!row) throw notFound();
        if (row.status === 'PENDING') return accountView(row, true);
        const assigned = withdrawalId
          ? await tx.sellerCashWithdrawal.findFirst({
              where: {
                id: withdrawalId,
                tenantId,
                bankAccountId: id,
                status: 'APPROVED',
                approvedByPlatformUserId: actor.userId,
              },
              select: { id: true },
            })
          : null;
        return accountView(row, Boolean(assigned));
      },
    );
  }

  register(actor: AuthPrincipal, command: RegisterPayoutAccountDto) {
    requireRole(actor, 'SELLER_OWNER');
    const tenantId = ledgerSeller(actor);
    const bankName = command.bankName.trim();
    const accountHolder = command.accountHolder.trim();
    if (bankName.length < 2 || accountHolder.length < 2)
      throw commercialError(
        'CASH_WITHDRAWAL_ACCOUNT_INVALID',
        'Enter the bank and beneficiary name.',
        'VALIDATION',
      );
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'cash_withdrawal.create', { tenantId }),
      async (tx) => {
        await this.lockForWrite(tx, tenantId);
        const { operationKey, accountNumber } = command;
        const old = await tx.sellerPayoutAccount.findUnique({
          where: { tenantId_operationKey: { tenantId, operationKey } },
        });
        if (old) {
          if (
            old.createdByUserId !== actor.userId ||
            old.bankName !== bankName ||
            old.accountHolder !== accountHolder ||
            old.accountNumber !== accountNumber
          )
            throw invalidState();
          return accountView(old);
        }
        const existing = await tx.sellerPayoutAccount.findFirst({
          where: {
            tenantId,
            bankName,
            accountNumber,
            status: { not: 'REJECTED' },
          },
        });
        if (existing)
          throw commercialError(
            'CASH_WITHDRAWAL_ACCOUNT_EXISTS',
            'This bank account is already registered.',
          );
        if (
          (await tx.sellerPayoutAccount.count({
            where: { tenantId, status: { not: 'REJECTED' } },
          })) >= 30
        ) {
          throw commercialError(
            'CASH_WITHDRAWAL_ACCOUNT_LIMIT',
            'The maximum number of bank accounts has been reached.',
          );
        }
        return accountView(
          await tx.sellerPayoutAccount.create({
            data: {
              tenantId,
              operationKey,
              createdByUserId: actor.userId,
              bankName,
              accountHolder,
              accountNumber,
              status: 'PENDING',
              createdAt: this.clock.now(),
            },
          }),
        );
      },
    );
  }

  decideAccount(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: PayoutAccountDecisionDto,
  ) {
    requireRole(actor, 'ORCA_ACCOUNTANT');
    const tenantId = ledgerSeller(actor, target);
    const status = command.decision === 'VERIFY' ? 'VERIFIED' : 'REJECTED';
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.create', { tenantId }),
      async (tx) => {
        await this.lockForWrite(tx, tenantId);
        const row = await tx.sellerPayoutAccount.findFirst({
          where: { id, tenantId },
        });
        if (!row) throw notFound();
        if (row.status === status) return accountView(row);
        if (row.status !== 'PENDING') throw invalidState();
        return accountView(
          await tx.sellerPayoutAccount.update({
            where: { id },
            data: {
              status,
              decidedByPlatformUserId: actor.userId,
              decidedAt: this.clock.now(),
            },
          }),
        );
      },
    );
  }

  request(actor: AuthPrincipal, command: RequestCashWithdrawalDto) {
    requireRole(actor, 'SELLER_OWNER');
    const tenantId = ledgerSeller(actor);
    const { operationKey, bankAccountId } = command;
    const amount = new Prisma.Decimal(command.amountVnd);
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'cash_withdrawal.create', { tenantId }),
      async (tx) => {
        await this.lockForWrite(tx, tenantId);
        const old = await tx.sellerCashWithdrawal.findUnique({
          where: { tenantId_operationKey: { tenantId, operationKey } },
          include: withBank,
        });
        if (old) {
          if (
            old.createdByUserId !== actor.userId ||
            old.bankAccountId !== bankAccountId ||
            !old.amountVnd.eq(amount)
          )
            throw invalidState();
          return withdrawalView(old);
        }
        if (
          !(await tx.sellerPayoutAccount.findFirst({
            where: { id: bankAccountId, tenantId, status: 'VERIFIED' },
            select: { id: true },
          }))
        ) {
          throw commercialError(
            'CASH_WITHDRAWAL_ACCOUNT_REQUIRED',
            'Select a verified bank account.',
            'BUSINESS_RULE',
          );
        }
        const { availableVnd } = await this.balance(tx, tenantId);
        if (!amount.gt(0) || amount.gt(availableVnd))
          throw commercialError(
            'CASH_WITHDRAWAL_BALANCE',
            'The withdrawal exceeds the available balance.',
            'BUSINESS_RULE',
          );
        return withdrawalView(
          await tx.sellerCashWithdrawal.create({
            data: {
              tenantId,
              bankAccountId,
              operationKey,
              createdByUserId: actor.userId,
              amountVnd: amount,
              status: 'REQUESTED',
              createdAt: this.clock.now(),
            },
            include: withBank,
          }),
        );
      },
    );
  }

  decide(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: CashWithdrawalDecisionDto,
  ) {
    requireRole(actor, 'ORCA_ACCOUNTANT');
    const tenantId = ledgerSeller(actor, target);
    const status = (
      { APPROVE: 'APPROVED', REJECT: 'REJECTED', FAIL: 'FAILED' } as const
    )[command.decision];
    const reason = command.reason?.trim();
    if (status !== 'APPROVED' && (!reason || reason.length < 5))
      throw commercialError(
        'CASH_WITHDRAWAL_REASON',
        'Enter a reason for releasing the held funds.',
        'VALIDATION',
      );
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.create', { tenantId }),
      async (tx) => {
        await this.lockForWrite(tx, tenantId);
        const row = await this.find(tx, tenantId, id);
        if (status === 'FAILED' && row.approvedByPlatformUserId)
          requireApprovingAccountant(row, actor);
        if (
          row.status === status &&
          (status === 'APPROVED' || row.reason === reason)
        )
          return withdrawalView(row);
        if (row.status !== (status === 'FAILED' ? 'APPROVED' : 'REQUESTED'))
          throw invalidState();
        if (status === 'APPROVED') {
          const { availableVnd } = await this.balance(tx, tenantId, row.id);
          if (row.amountVnd.gt(availableVnd))
            throw commercialError(
              'CASH_WITHDRAWAL_BALANCE',
              'The withdrawal exceeds the available balance.',
              'BUSINESS_RULE',
            );
        }
        const now = this.clock.now();
        return withdrawalView(
          await tx.sellerCashWithdrawal.update({
            where: { id },
            data: {
              status,
              ...(status === 'APPROVED'
                ? { approvedAt: now, approvedByPlatformUserId: actor.userId }
                : {
                    reason,
                    decidedAt: now,
                    decidedByPlatformUserId: actor.userId,
                  }),
            },
            include: withBank,
          }),
        );
      },
    );
  }

  async evidence(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    bytes: Uint8Array,
  ) {
    requireRole(actor, 'ORCA_ACCOUNTANT');
    const tenantId = ledgerSeller(actor, target);
    if (
      bytes.length > 20 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-'
    ) {
      throw commercialError(
        'PDF_REQUIRED',
        'Upload a verified bank statement PDF under 20 MB.',
        'VALIDATION',
      );
    }
    const contract = await this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const row = await this.find(tx, tenantId, id);
        if (row.status !== 'APPROVED') throw invalidState();
        requireApprovingAccountant(row, actor);
        return tx.sellerContract.findFirst({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
      },
    );
    if (!contract)
      throw commercialError(
        'CONTRACT_NOT_FOUND',
        'A seller contract is required for private bank evidence.',
        'NOT_FOUND',
      );
    const evidenceKey = `tenants/${tenantId}/contracts/${contract.id}/withdrawal-${id}-${randomUUID()}.pdf`;
    return {
      evidenceKey,
      sha256: await this.artifacts.putImmutable(
        evidenceKey,
        bytes,
        'application/pdf',
      ),
    };
  }

  async record(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: CashWithdrawalTransferDto,
  ) {
    requireRole(actor, 'ORCA_ACCOUNTANT');
    const tenantId = ledgerSeller(actor, target);
    const bankReference = command.bankReference.trim().toUpperCase();
    const transferredAt = new Date(command.transferredAt);
    const { evidenceKey } = command;
    if (
      bankReference.length < 3 ||
      !Number.isFinite(transferredAt.getTime()) ||
      !new RegExp(
        `^tenants/${tenantId}/contracts/[a-f0-9-]{36}/withdrawal-${id}-[a-f0-9-]{36}\\.pdf$`,
      ).test(evidenceKey)
    ) {
      throw commercialError(
        'CASH_WITHDRAWAL_TRANSFER_INVALID',
        'Use this request’s bank reference, timestamp and uploaded PDF.',
        'VALIDATION',
      );
    }
    const matches = (row: Withdrawal) =>
      row.status === 'PAID' &&
      row.bankReference === bankReference &&
      row.evidenceKey === evidenceKey &&
      row.transferredAt?.getTime() === transferredAt.getTime();
    const initial = await this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      (tx) => this.find(tx, tenantId, id),
    );
    requireApprovingAccountant(initial, actor);
    if (matches(initial)) return withdrawalView(initial);
    if (initial.status !== 'APPROVED') throw invalidState();
    await this.artifacts.evidenceHash(evidenceKey);
    try {
      return await this.db.withOrcaActor(
        orcaDatabaseContext(actor, 'finance.create', { tenantId }),
        async (tx) => {
          await this.lockForWrite(tx, tenantId);
          const row = await this.find(tx, tenantId, id);
          if (matches(row)) return withdrawalView(row);
          const now = this.clock.now();
          if (
            row.status !== 'APPROVED' ||
            !row.approvedAt ||
            transferredAt < row.approvedAt ||
            transferredAt > now
          ) {
            throw commercialError(
              'CASH_WITHDRAWAL_TRANSFER_INVALID',
              'Record the actual transfer time after approval.',
              'VALIDATION',
            );
          }
          const paid = await tx.sellerCashWithdrawal.update({
            where: { id },
            data: {
              status: 'PAID',
              decidedAt: now,
              decidedByPlatformUserId: actor.userId,
              bankReference,
              transferredAt,
              evidenceKey,
            },
            include: withBank,
          });
          await tx.sellerLedgerEntry.create({
            data: {
              id: randomUUID(),
              tenantId,
              accountKind: 'OPERATING',
              entryType: 'PAYOUT',
              signedAmountVnd: row.amountVnd.negated(),
              sourceType: 'CASH_WITHDRAWAL',
              sourceId: id,
              componentKey: 'CASH_WITHDRAWAL',
              effectiveAt: transferredAt,
              postedAt: now,
              evidenceRef: evidenceKey,
            },
          });
          return withdrawalView(paid);
        },
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2002' || error.meta?.['code'] === '23505')
      ) {
        throw commercialError(
          'PAYOUT_BANK_REFERENCE_CONFLICT',
          'This bank transfer reference has already been recorded.',
        );
      }
      throw error;
    }
  }

  private async find(
    tx: Prisma.TransactionClient,
    tenantId: string,
    id: string,
  ) {
    const row = await tx.sellerCashWithdrawal.findFirst({
      where: { tenantId, id },
      include: withBank,
    });
    if (!row) throw notFound();
    return row;
  }
}
