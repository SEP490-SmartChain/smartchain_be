import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type PayoutStatement } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';
import { PrivateArtifactStorage } from '@orca/uploads';

import { billingDate } from '../domain/billing-calendar';
import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256, vnd } from '../domain/commercial.rules';
import { isPayoutProceeds } from '../domain/payout-proceeds';
import { payoutWeek } from '../domain/payout-calendar';
import type {
  PayoutCommandDto,
  PayoutDisputeCommandDto,
  PayoutMutationDto,
  PayoutResolveCommandDto,
  PayoutTransferCommandDto,
} from '../dto/payout.dto';
import { BillingClock } from './billing-clock';
import { ledgerSeller } from './ledger-query.service';

const MANUAL_BANK_NAMESPACE = 'ORCA_MANUAL_BANK';

function requireAccountant(actor: AuthPrincipal): void {
  if (
    actor.actorScope !== 'PLATFORM' ||
    !actor.roles.includes('ORCA_ACCOUNTANT')
  )
    throw commercialError(
      'ACCOUNTANT_REQUIRED',
      'Only the current Accountant may perform this financial decision.',
      'AUTHORIZATION',
    );
}
function requireOwner(actor: AuthPrincipal): void {
  if (actor.actorScope !== 'TENANT' || !actor.roles.includes('SELLER_OWNER'))
    throw commercialError(
      'PAYOUT_OWNER_REQUIRED',
      'Only the Seller Owner may review a statement.',
      'AUTHORIZATION',
    );
}

@Injectable()
export class PayoutCommandService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
    private readonly artifacts: PrivateArtifactStorage,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  private async operation(
    actor: AuthPrincipal,
    tenantId: string,
    statementId: string,
    action:
      | 'finance.create'
      | 'statement_review.update'
      | 'payout_review.create',
    kind: string,
    command: PayoutCommandDto,
    payload: Prisma.InputJsonObject,
    run: (
      tx: Prisma.TransactionClient,
      statement: PayoutStatement,
      now: Date,
    ) => Promise<PayoutMutationDto>,
  ): Promise<PayoutMutationDto> {
    const hash = sha256(
      canonicalJson({
        tenantId,
        statementId,
        actorId: actor.userId,
        kind,
        version: command.version,
        ...payload,
      }),
    );
    const result = await this.db
      .withOrcaActor(
        orcaDatabaseContext(actor, action, { tenantId }),
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
          const old = await tx.payoutOperation.findUnique({
            where: {
              tenantId_reference: { tenantId, reference: command.operationKey },
            },
          });
          if (old) {
            if (old.requestHash !== hash || old.kind !== kind)
              throw commercialError(
                'PAYOUT_OPERATION_CONFLICT',
                'This operation reference already has a different command.',
              );
            const result = old.result;
            if (
              !result ||
              typeof result !== 'object' ||
              Array.isArray(result) ||
              typeof result['statementId'] !== 'string' ||
              typeof result['status'] !== 'string' ||
              typeof result['version'] !== 'number'
            )
              throw commercialError(
                'PAYOUT_OPERATION_INVALID',
                'Reconcile the stored operation receipt.',
              );
            return {
              statementId: result['statementId'],
              status: result['status'],
              version: result['version'],
              ...(typeof result['disputeId'] === 'string'
                ? { disputeId: result['disputeId'] }
                : {}),
              ...(typeof result['transferId'] === 'string'
                ? { transferId: result['transferId'] }
                : {}),
            };
          }
          const statement = await tx.payoutStatement.findFirst({
            where: { id: statementId, tenantId },
          });
          if (!statement)
            throw commercialError(
              'PAYOUT_NOT_FOUND',
              'The statement is unavailable in this seller scope.',
              'NOT_FOUND',
            );
          if (!statement.cutoffAt)
            throw commercialError(
              'PAYOUT_LEGACY_RECONCILIATION',
              'Reconcile the legacy statement before using the reviewed payout flow.',
            );
          if (statement.version !== command.version)
            throw commercialError(
              'PAYOUT_VERSION_CONFLICT',
              'Reload the statement before submitting this decision.',
            );
          const now = this.clock.now();
          const result = await run(tx, statement, now);
          await tx.payoutOperation.create({
            data: {
              id: randomUUID(),
              tenantId,
              reference: command.operationKey,
              kind,
              requestHash: hash,
              result: { ...result },
            },
          });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                ownerScope: 'TENANT',
                tenantId,
                aggregateType: 'payout_statement',
                aggregateId: statementId,
                type:
                  kind === 'SEND'
                    ? 'payout.sent'
                    : kind === 'PAY'
                      ? 'payout.paid'
                      : kind === 'DISPUTE'
                        ? 'payout.line_disputed'
                        : 'payout.reviewed',
                schemaVersion: 1,
                payload: {
                  version: '1.0',
                  tenantId,
                  statementId,
                  operationKey: command.operationKey,
                  action: kind,
                  actorId: actor.userId,
                  status: result.status,
                  reviewDeadlineAt: statement.reviewDeadlineAt.toISOString(),
                },
              },
            ],
          });
          return result;
        },
      )
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
          throw commercialError(
            'PAYOUT_BANK_REFERENCE_CONFLICT',
            'This bank transfer reference has already been recorded.',
          );
        throw error;
      });
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    return result;
  }

  async send(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: PayoutCommandDto,
  ): Promise<PayoutMutationDto> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target);
    return this.operation(
      actor,
      tenantId,
      id,
      'finance.create',
      'SEND',
      command,
      {},
      async (tx, row, now) => {
        if (row.status !== 'DRAFT' || now >= row.reviewDeadlineAt)
          throw commercialError(
            'PAYOUT_REVIEW_CLOSED',
            'Only a draft with an open review window can be sent.',
          );
        await tx.payoutStatement.update({
          where: { id },
          data: { status: 'SENT', sentAt: now, version: { increment: 1 } },
        });
        return { statementId: id, status: 'SENT', version: row.version + 1 };
      },
    );
  }

  async confirm(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: PayoutCommandDto,
  ): Promise<PayoutMutationDto> {
    requireOwner(actor);
    const tenantId = ledgerSeller(actor, target);
    return this.operation(
      actor,
      tenantId,
      id,
      'statement_review.update',
      'CONFIRM',
      command,
      {},
      async (tx, row, now) => {
        if (row.status !== 'SENT' || now >= row.reviewDeadlineAt)
          throw commercialError(
            'PAYOUT_REVIEW_CLOSED',
            'The sent statement is no longer open for confirmation.',
          );
        await tx.payoutStatement.update({
          where: { id },
          data: {
            status: 'CONFIRMED',
            confirmedAt: now,
            confirmedByUserId: actor.userId,
            version: { increment: 1 },
          },
        });
        return {
          statementId: id,
          status: 'CONFIRMED',
          version: row.version + 1,
        };
      },
    );
  }

  async dispute(
    actor: AuthPrincipal,
    id: string,
    lineId: string,
    target: string | undefined,
    command: PayoutDisputeCommandDto,
  ): Promise<PayoutMutationDto> {
    requireOwner(actor);
    const tenantId = ledgerSeller(actor, target);
    const reason = command.reason.trim();
    if (reason.length < 5)
      throw commercialError(
        'PAYOUT_REASON_REQUIRED',
        'Explain the disputed line.',
        'VALIDATION',
      );
    return this.operation(
      actor,
      tenantId,
      id,
      'payout_review.create',
      'DISPUTE',
      command,
      { lineId, reason },
      async (tx, row, now) => {
        if (row.status !== 'SENT' || now >= row.reviewDeadlineAt)
          throw commercialError(
            'PAYOUT_REVIEW_CLOSED',
            'Only a sent line within the review window can be disputed.',
          );
        const line = await tx.payoutLine.findFirst({
          where: { id: lineId, statementId: id, tenantId },
          include: {
            orcaPayoutDisputePayoutLineId: {
              where: { status: 'OPEN' },
              select: { id: true },
            },
          },
        });
        if (!line)
          throw commercialError(
            'PAYOUT_LINE_NOT_FOUND',
            'This statement does not contain the requested line.',
            'NOT_FOUND',
          );
        if (line.orcaPayoutDisputePayoutLineId.length)
          throw commercialError(
            'PAYOUT_LINE_ALREADY_DISPUTED',
            'This line already has an open dispute.',
          );
        const disputeId = randomUUID();
        await tx.payoutDispute.create({
          data: {
            id: disputeId,
            tenantId,
            payoutLineId: lineId,
            disputedAmountVnd: line.includedAmountVnd.abs(),
            reason,
            status: 'OPEN',
            createdAt: now,
          },
        });
        // A dispute changes what is being reviewed. Invalidate stale tabs without
        // granting Owner any financial-field or line-update authority.
        await tx.payoutStatement.update({
          where: { id },
          data: { version: { increment: 1 } },
        });
        return {
          statementId: id,
          status: row.status,
          version: row.version + 1,
          disputeId,
        };
      },
    );
  }

  async resolve(
    actor: AuthPrincipal,
    id: string,
    disputeId: string,
    target: string | undefined,
    command: PayoutResolveCommandDto,
  ): Promise<PayoutMutationDto> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target);
    const reason = command.reason.trim();
    const adjustment = new Prisma.Decimal(command.adjustmentVnd);
    return this.operation(
      actor,
      tenantId,
      id,
      'finance.create',
      'RESOLVE',
      command,
      { disputeId, reason, adjustmentVnd: adjustment.toFixed(0) },
      async (tx, row, now) => {
        const dispute = await tx.payoutDispute.findFirst({
          where: {
            id: disputeId,
            tenantId,
            orcaPayoutLine: { statementId: id },
          },
          include: { orcaPayoutLine: true },
        });
        if (!dispute || dispute.status !== 'OPEN')
          throw commercialError(
            'PAYOUT_DISPUTE_NOT_OPEN',
            'The dispute is unavailable or already resolved.',
          );
        if (
          ![
            'CONFIRMED',
            'AUTO_CONFIRMED',
            'APPROVED',
            'PAID',
            'CLOSED',
          ].includes(row.status) &&
          !(row.status === 'SENT' && now >= row.reviewDeadlineAt)
        )
          throw commercialError(
            'PAYOUT_DISPUTE_DEFER_FIRST',
            'Resolve disputed lines after statement confirmation or the review deadline.',
          );
        if (
          !adjustment.isInteger() ||
          adjustment.abs().gt(dispute.disputedAmountVnd) ||
          reason.length < 5
        )
          throw commercialError(
            'PAYOUT_ADJUSTMENT_INVALID',
            'The evidenced correction cannot exceed the disputed line.',
            'VALIDATION',
          );
        let adjustmentEntryId: string | null = null;
        if (!adjustment.isZero()) {
          adjustmentEntryId = randomUUID();
          await tx.sellerLedgerEntry.create({
            data: {
              id: adjustmentEntryId,
              tenantId,
              accountKind: 'OPERATING',
              entryType: 'ADJUST',
              signedAmountVnd: adjustment,
              sourceType: 'PAYOUT_DISPUTE',
              sourceId: disputeId,
              componentKey: 'RESOLUTION',
              effectiveAt: now,
              postedAt: now,
              evidenceRef: `payout-dispute:${disputeId}:${sha256(reason)}`,
            },
          });
        }
        await tx.payoutDispute.update({
          where: { id: disputeId },
          data: {
            status: adjustment.isZero() ? 'REJECTED' : 'RESOLVED',
            resolvedAt: now,
            resolvedByPlatformUserId: actor.userId,
            adjustmentEntryId,
            resolutionReason: reason,
          },
        });
        if (
          !['PAID', 'CLOSED'].includes(row.status) &&
          ['ELIGIBLE', 'DISPUTED'].includes(dispute.orcaPayoutLine.lineStatus)
        ) {
          await tx.payoutLine.update({
            where: { id: dispute.payoutLineId },
            data: { lineStatus: 'DEFERRED' },
          });
        }
        return {
          statementId: id,
          status: row.status,
          version: row.version,
          disputeId,
        };
      },
    );
  }

  async approve(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: PayoutCommandDto,
  ): Promise<PayoutMutationDto> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target);
    return this.operation(
      actor,
      tenantId,
      id,
      'finance.create',
      'APPROVE',
      command,
      {},
      async (tx, row, now) => {
        if (
          row.cycleKind === 'ON_DEMAND'
            ? row.status !== 'CONFIRMED'
            : !['CONFIRMED', 'AUTO_CONFIRMED'].includes(row.status) ||
              now < row.reviewDeadlineAt ||
              now >= payoutWeek(row.cutoffAt ?? now).paymentDeadlineAt
        )
          throw commercialError(
            'PAYOUT_APPROVAL_NOT_DUE',
            row.cycleKind === 'ON_DEMAND'
              ? 'Approve an on-demand statement after the Seller confirms it.'
              : 'Approve a confirmed statement from Wednesday until the next Monday cutoff.',
          );
        const lines = await tx.payoutLine.findMany({
          where: { tenantId, statementId: id },
          include: {
            orcaLedgerEntry: { select: { entryType: true, sourceType: true } },
            orcaPayoutDisputePayoutLineId: {
              where: { status: 'OPEN' },
              select: { id: true },
            },
          },
        });
        const undisputedProceeds = lines
          .filter(
            (line) =>
              !line.orcaPayoutDisputePayoutLineId.length &&
              line.lineStatus !== 'DEFERRED' &&
              line.includedAmountVnd.gt(0) &&
              isPayoutProceeds(
                line.orcaLedgerEntry.entryType,
                line.orcaLedgerEntry.sourceType,
              ),
          )
          .reduce(
            (sum, line) => sum.plus(line.includedAmountVnd),
            new Prisma.Decimal(0),
          );
        const balance = await tx.sellerLedgerEntry.aggregate({
          where: { tenantId, accountKind: 'OPERATING' },
          _sum: { signedAmountVnd: true },
        });
        const disputedCredits = lines
          .filter(
            (line) =>
              line.orcaPayoutDisputePayoutLineId.length &&
              line.includedAmountVnd.gt(0),
          )
          .reduce(
            (sum, line) => sum.plus(line.includedAmountVnd),
            new Prisma.Decimal(0),
          );
        // Current balance still contains unresolved credits from earlier periods.
        // They cannot fund another statement's fees or transfer while held.
        const openDisputes = await tx.payoutDispute.aggregate({
          where: {
            tenantId,
            status: 'OPEN',
            orcaPayoutLine: { includedAmountVnd: { gt: 0 } },
          },
          _sum: { disputedAmountVnd: true },
        });
        const heldCredits =
          openDisputes._sum.disputedAmountVnd ?? new Prisma.Decimal(0);
        const reserved = await tx.payoutStatement.aggregate({
          where: { tenantId, status: 'APPROVED', id: { not: id } },
          _sum: { approvedAmountVnd: true },
        });
        const amount = Prisma.Decimal.max(
          0,
          Prisma.Decimal.min(
            row.eligibleAmountVnd.minus(disputedCredits),
            undisputedProceeds,
            (balance._sum.signedAmountVnd ?? new Prisma.Decimal(0))
              .minus(reserved._sum.approvedAmountVnd ?? 0)
              .minus(heldCredits),
          ),
        );
        const status = amount.gt(0) ? 'APPROVED' : 'CLOSED';
        for (const line of lines) {
          const next =
            amount.isZero() ||
            line.lineStatus === 'DEFERRED' ||
            line.orcaPayoutDisputePayoutLineId.length
              ? 'DEFERRED'
              : 'CONFIRMED';
          if (line.lineStatus !== next)
            await tx.payoutLine.update({
              where: { id: line.id },
              data: { lineStatus: next },
            });
        }
        await tx.payoutStatement.update({
          where: { id },
          data: {
            status,
            approvedAt: now,
            approvedByPlatformUserId: actor.userId,
            approvedAmountVnd: amount,
            ...(amount.isZero() ? { closedAt: now } : {}),
            version: { increment: 1 },
          },
        });
        return { statementId: id, status, version: row.version + 1 };
      },
    );
  }

  async uploadEvidence(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    bytes: Uint8Array,
  ): Promise<{ evidenceKey: string; sha256: string }> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target);
    if (
      !bytes.length ||
      bytes.length > 20 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-'
    )
      throw commercialError(
        'PDF_REQUIRED',
        'Upload a verified bank statement PDF under 20 MB.',
        'VALIDATION',
      );
    const contract = await this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        if (
          !(await tx.payoutStatement.findFirst({
            where: { id, tenantId, status: 'APPROVED' },
            select: { id: true },
          }))
        )
          throw commercialError(
            'PAYOUT_NOT_APPROVED',
            'The statement is not approved for transfer.',
          );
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
    const evidenceKey = `tenants/${tenantId}/contracts/${contract.id}/payout-${id}-${randomUUID()}.pdf`;
    return {
      evidenceKey,
      sha256: await this.artifacts.putImmutable(
        evidenceKey,
        bytes,
        'application/pdf',
      ),
    };
  }

  async pay(
    actor: AuthPrincipal,
    id: string,
    target: string | undefined,
    command: PayoutTransferCommandDto,
  ): Promise<PayoutMutationDto> {
    requireAccountant(actor);
    const tenantId = ledgerSeller(actor, target);
    const amount = vnd(command.amountVnd);
    const bankReference = command.bankReference.trim();
    const transferredAt = new Date(command.transferredAt);
    if (
      !Number.isFinite(transferredAt.getTime()) ||
      !/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        command.transferredAt,
      )
    )
      throw commercialError(
        'PAYOUT_TRANSFER_INVALID',
        'Supply the actual transfer timestamp with an explicit timezone.',
        'VALIDATION',
      );
    if (
      !new RegExp(
        `^tenants/${tenantId}/contracts/[a-f0-9-]{36}/payout-${id}-[a-f0-9-]{36}\\.pdf$`,
      ).test(command.evidenceKey) ||
      bankReference.length < 3
    )
      throw commercialError(
        'PAYOUT_EVIDENCE_INVALID',
        'Use server-uploaded evidence for this seller statement.',
        'VALIDATION',
      );
    // Authorize before touching storage; no provider call inside a DB transaction.
    const isReplay = await this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        if (
          !(await tx.payoutStatement.findFirst({
            where: { id, tenantId },
            select: { id: true },
          }))
        )
          throw commercialError(
            'PAYOUT_NOT_FOUND',
            'The statement is unavailable.',
            'NOT_FOUND',
          );
        return Boolean(
          await tx.payoutOperation.findUnique({
            where: {
              tenantId_reference: { tenantId, reference: command.operationKey },
            },
            select: { id: true },
          }),
        );
      },
    );
    if (!isReplay) await this.artifacts.evidenceHash(command.evidenceKey);
    return this.operation(
      actor,
      tenantId,
      id,
      'finance.create',
      'PAY',
      command,
      {
        amountVnd: amount.toFixed(0),
        bankReference,
        bankSourceNamespace: MANUAL_BANK_NAMESPACE,
        evidenceKey: command.evidenceKey,
        transferredAt: transferredAt.toISOString(),
      },
      async (tx, row, now) => {
        if (
          row.status !== 'APPROVED' ||
          !row.approvedAmountVnd?.eq(amount) ||
          !amount.gt(0) ||
          !row.approvedAt ||
          transferredAt < row.approvedAt ||
          transferredAt > now ||
          // On-demand statements have no weekly transfer window: any time after approval.
          (row.cycleKind === 'WEEKLY' &&
            (transferredAt < row.reviewDeadlineAt ||
              transferredAt >=
                payoutWeek(row.cutoffAt ?? now).paymentDeadlineAt))
        )
          throw commercialError(
            'PAYOUT_TRANSFER_INVALID',
            'Record the approved amount and actual transfer after approval and before the next Monday cutoff.',
            'VALIDATION',
          );
        if (
          await tx.payoutTransfer.findUnique({
            where: {
              bankSourceNamespace_bankReference: {
                bankSourceNamespace: MANUAL_BANK_NAMESPACE,
                bankReference,
              },
            },
          })
        )
          throw commercialError(
            'PAYOUT_BANK_REFERENCE_CONFLICT',
            'This bank transfer reference has already been recorded.',
          );
        const transferId = randomUUID();
        await tx.payoutTransfer.create({
          data: {
            id: transferId,
            tenantId,
            statementId: id,
            transferKind: 'WEEKLY',
            bankSourceNamespace: MANUAL_BANK_NAMESPACE,
            bankReference,
            amountVnd: amount,
            status: 'CONFIRMED',
            confirmedByPlatformUserId: actor.userId,
            confirmedAt: transferredAt,
            // Lateness is measured against the Wednesday payment day; on-demand has none.
            isLate:
              row.cycleKind === 'WEEKLY' &&
              billingDate(transferredAt) !== billingDate(row.reviewDeadlineAt),
            evidenceKey: command.evidenceKey,
            requestHash: sha256(
              canonicalJson({
                statementId: id,
                amountVnd: amount.toFixed(0),
                bankReference,
                evidenceKey: command.evidenceKey,
                transferredAt: transferredAt.toISOString(),
              }),
            ),
          },
        });
        await tx.sellerLedgerEntry.create({
          data: {
            id: randomUUID(),
            tenantId,
            accountKind: 'OPERATING',
            entryType: 'PAYOUT',
            signedAmountVnd: amount.negated(),
            sourceType: 'PAYOUT_TRANSFER',
            sourceId: transferId,
            componentKey: 'WEEKLY',
            effectiveAt: transferredAt,
            postedAt: now,
            evidenceRef: command.evidenceKey,
          },
        });
        await tx.payoutLine.updateMany({
          where: { tenantId, statementId: id, lineStatus: 'CONFIRMED' },
          data: { lineStatus: 'PAID' },
        });
        await tx.payoutStatement.update({
          where: { id },
          data: { status: 'PAID', closedAt: now, version: { increment: 1 } },
        });
        return {
          statementId: id,
          status: 'PAID',
          version: row.version + 1,
          transferId,
        };
      },
    );
  }
}
