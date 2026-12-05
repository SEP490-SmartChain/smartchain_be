import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type InvoiceDocumentType } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

import {
  billingDate,
  billingDueOn,
  billingPeriod,
} from '../domain/billing-calendar';
import { commercialError } from '../domain/commercial.errors';
import { BillingClock } from './billing-clock';
import type { ClosePeriodPreviewDto } from '../dto/invoice-query.dto';

type Tx = Prisma.TransactionClient;
interface SourceLine {
  billableEventId?: string;
  ledgerEntryId?: string;
  descriptionSnapshot: string;
  quantity: Prisma.Decimal;
  unit: string;
  unitPriceVnd: Prisma.Decimal;
  amountVnd: Prisma.Decimal;
}

@Injectable()
export class MonthlyInvoiceService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async subscribe(tenantId: string): Promise<string | null> {
    const now = this.clock.now();
    const day = billingDate(now);
    const month = day.slice(0, 7);
    const { start } = billingPeriod(month);
    const date = new Date(`${month}-01T00:00:00Z`);
    const invoiceId = await this.db.withSystemJobContext(
      'billing_monthly',
      'finance.create',
      async (tx) => {
        await this.workerScope(tx, tenantId);
        await this.lock(tx, tenantId);
        const tenant = await tx.tenant.findFirst({
          where: { id: tenantId },
          select: {
            currentContractId: true,
            serviceActivatedAt: true,
            serviceStatus: true,
          },
        });
        if (
          !tenant?.serviceActivatedAt ||
          tenant.serviceStatus === 'CLOSED' ||
          billingDate(tenant.serviceActivatedAt).slice(0, 7) >= month
        )
          return null;
        const contract = await tx.sellerContract.findFirst({
          where: {
            id: tenant.currentContractId ?? '',
            tenantId,
            status: { in: ['ACCEPTED', 'CONFIRMED', 'TERMINATING'] },
            effectiveFrom: { lte: date },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: date } }],
          },
        });
        if (!contract) return null;
        const existing = await tx.invoice.findUnique({
          where: {
            contractId_documentType_periodKey: {
              contractId: contract.id,
              documentType: 'PLAN',
              periodKey: month,
            },
          },
        });
        if (existing) return existing.id;
        const waiting = await tx.sellerPlanChange.count({
          where: {
            tenantId,
            contractId: contract.id,
            status: 'SCHEDULED',
            effectiveOn: { lte: date },
          },
        });
        if (waiting)
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
            message:
              'Apply the scheduled plan change before issuing this period.',
            messageKey: 'commercial.BILLING_PLAN_CHANGE_PENDING',
            retryable: true,
          });
        // Read APPLIED after the pending barrier: a concurrent transition must
        // never make this issuance fall back to the contract's older plan.
        const change = await tx.sellerPlanChange.findFirst({
          where: {
            tenantId,
            contractId: contract.id,
            status: 'APPLIED',
            effectiveOn: { lte: date },
          },
          orderBy: [{ effectiveOn: 'desc' }, { createdAt: 'desc' }],
        });
        const plan = await tx.servicePlanVersion.findUnique({
          where: { id: change?.planVersionId ?? contract.planVersionId },
        });
        if (!plan)
          throw commercialError(
            'BILLING_PLAN_MISSING',
            'The agreed plan version is unavailable.',
            'NOT_FOUND',
          );
        const id = await this.issue(
          tx,
          tenantId,
          contract.id,
          month,
          'PLAN',
          [
            {
              descriptionSnapshot: `Subscription plan ${plan.id} v${plan.versionNo} / ${month}`,
              quantity: new Prisma.Decimal(1),
              unit: 'MONTH',
              unitPriceVnd: plan.monthlyFeeVnd,
              amountVnd: plan.monthlyFeeVnd,
            },
          ],
          now,
        );
        if (plan.monthlyFeeVnd.gt(0))
          await tx.sellerLedgerEntry.create({
            data: {
              id: randomUUID(),
              tenantId,
              accountKind: 'OPERATING',
              entryType: 'FEE',
              signedAmountVnd: plan.monthlyFeeVnd.negated(),
              sourceType: 'SUBSCRIPTION',
              sourceId: id,
              componentKey: month,
              effectiveAt: start,
              postedAt: now,
              evidenceRef: id,
            },
          });
        return id;
      },
      { tenantId, jobId: month },
    );
    if (invoiceId) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return invoiceId;
  }

  async close(
    tenantId: string,
    month: string,
    actor: AuthPrincipal,
  ): Promise<{ invoiceIds: string[] }> {
    const period = billingPeriod(month);
    const now = this.clock.now();
    if (period.end > now)
      throw commercialError(
        'BILLING_PERIOD_OPEN',
        'Only a completed business month can be closed.',
        'BUSINESS_RULE',
      );
    if (
      !actor ||
      actor.actorScope !== 'PLATFORM' ||
      !actor.roles.includes('ORCA_ACCOUNTANT')
    )
      throw commercialError(
        'BILLING_ACCOUNTANT_REQUIRED',
        'Only the Accountant may close a seller statement.',
        'AUTHORIZATION',
      );
    const close = async (tx: Tx) => {
      await this.lock(tx, tenantId);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'service-meter:' + tenantId},0))`;
      const closure = await tx.billingPeriodClosure.findUnique({
        where: { tenantId_periodKey: { tenantId, periodKey: month } },
      });
      if (closure) return { invoiceIds: closure.invoiceIds };
      const [pending] = await tx.$queryRaw<
        { pending: boolean }[]
      >`SELECT orca_billing_pending(${tenantId}::uuid,${period.end}::timestamptz) AS pending`;
      if (!pending || pending.pending)
        throw commercialError(
          'BILLING_SOURCES_PENDING',
          'Complete or reconcile pending billing sources before closing.',
        );
      const contracts = await tx.sellerContract.findMany({
        where: {
          tenantId,
          status: {
            in: ['ACCEPTED', 'CONFIRMED', 'TERMINATING', 'TERMINATED'],
          },
        },
      });
      const prior = await tx.invoice.findMany({
        where: { tenantId, documentType: 'SERVICE', periodKey: month },
        select: { id: true, contractId: true },
      });
      const completed = new Set(prior.map((x) => x.contractId));
      const groups = new Map<string, SourceLine[]>();
      const contractAt = (at: Date, frozen?: Prisma.JsonValue) => {
        const date = new Date(`${billingDate(at)}T00:00:00Z`);
        const frozenId =
          frozen &&
          typeof frozen === 'object' &&
          !Array.isArray(frozen) &&
          typeof frozen['contractId'] === 'string'
            ? frozen['contractId']
            : undefined;
        const matches = contracts.filter((c) =>
          frozenId
            ? c.id === frozenId
            : c.effectiveFrom <= date &&
              (!c.effectiveTo || c.effectiveTo >= date),
        );
        if (matches.length !== 1 || !matches[0])
          throw commercialError(
            'BILLING_SOURCE_CONTRACT',
            'Reconcile the original contract for this financial source.',
          );
        return matches[0].id;
      };
      const append = (contractId: string, line: SourceLine) => {
        if (!completed.has(contractId)) {
          const lines = groups.get(contractId) ?? [];
          lines.push(line);
          groups.set(contractId, lines);
        }
      };
      const events = await tx.billableEvent.findMany({
        where: {
          tenantId,
          eventAt: { lt: period.end },
          orcaInvoiceLineBillableEventId: { none: {} },
        },
        orderBy: [{ eventAt: 'asc' }, { id: 'asc' }],
        take: 10001,
      });
      const adjustments = await tx.sellerLedgerEntry.findMany({
        where: {
          tenantId,
          accountKind: 'OPERATING',
          entryType: { in: ['ADJUST', 'CLAIM_CREDIT'] },
          effectiveAt: { lt: period.end },
          invoiceAdjustmentLines: { none: {} },
        },
        orderBy: [{ effectiveAt: 'asc' }, { id: 'asc' }],
        take: 10001,
      });
      if (events.length + adjustments.length > 10000)
        throw commercialError(
          'BILLING_STATEMENT_LIMIT',
          'Split/reconcile this statement before retrying.',
          'BUSINESS_RULE',
        );
      for (const e of events)
        append(contractAt(e.eventAt, e.calculationSnapshot), {
          billableEventId: e.id,
          descriptionSnapshot: e.feeType,
          quantity: e.quantity,
          unit: e.unit,
          unitPriceVnd: e.unitPriceVnd,
          amountVnd: e.amountVnd,
        });
      const claimCreditIds = adjustments
        .filter((e) => e.entryType === 'CLAIM_CREDIT')
        .map((e) => e.id);
      const claimContracts = new Map(
        (claimCreditIds.length
          ? await tx.$queryRaw<
              { ledger_id: string; contract_id: string }[]
            >`SELECT * FROM public.orca_claim_statement_contracts(${tenantId}::uuid,${claimCreditIds}::uuid[])`
          : []
        ).map((source) => [source.ledger_id, source.contract_id]),
      );
      for (const e of adjustments) {
        const frozenContract = claimContracts.get(e.id);
        if (e.entryType === 'CLAIM_CREDIT' && !frozenContract)
          throw commercialError(
            'BILLING_SOURCE_CONTRACT',
            'Reconcile the original contract for this claim credit.',
          );
        append(
          contractAt(
            e.effectiveAt,
            frozenContract ? { contractId: frozenContract } : undefined,
          ),
          {
            ledgerEntryId: e.id,
            descriptionSnapshot:
              e.entryType === 'CLAIM_CREDIT'
                ? 'CLAIM_CREDIT'
                : `ADJUST ${e.sourceType}`,
            quantity: new Prisma.Decimal(1),
            unit: e.entryType === 'CLAIM_CREDIT' ? 'CLAIM' : 'ADJUST',
            unitPriceVnd: e.signedAmountVnd.negated(),
            amountVnd: e.signedAmountVnd.negated(),
          },
        );
      }
      const ids = prior.map((x) => x.id);
      for (const [contractId, lines] of groups)
        ids.push(
          await this.issue(
            tx,
            tenantId,
            contractId,
            month,
            'SERVICE',
            lines,
            now,
          ),
        );
      const closureId = randomUUID();
      await tx.billingPeriodClosure.create({
        data: {
          id: closureId,
          tenantId,
          periodKey: month,
          invoiceIds: ids,
          closedAt: now,
        },
      });
      await tx.outboxEvent.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId,
            ownerScope: 'TENANT',
            aggregateType: 'billing_period',
            aggregateId: closureId,
            type: 'billing.period_closed',
            payload: {
              schemaVersion: 1,
              tenantId,
              periodKey: month,
              invoiceIds: ids,
              actorId: actor.userId,
            },
          },
        ],
      });
      return { invoiceIds: ids };
    };
    const res = await this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.create', { tenantId }),
      close,
    );
    if (res.invoiceIds.length > 0) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return res;
  }

  /** Read-only preview of what Chot ky would issue for one seller month. Writes nothing. */
  async preview(
    tenantId: string,
    month: string,
    actor: AuthPrincipal,
  ): Promise<ClosePeriodPreviewDto> {
    const period = billingPeriod(month);
    if (
      !actor ||
      actor.actorScope !== 'PLATFORM' ||
      !actor.roles.includes('ORCA_ACCOUNTANT')
    )
      throw commercialError(
        'BILLING_ACCOUNTANT_REQUIRED',
        'Only the Accountant may preview a seller statement.',
        'AUTHORIZATION',
      );
    // Read as the Accountant scoped to this seller, like close(); an unscoped SYSTEM context
    // sees no seller-scoped rows under RLS and previewed every month as empty.
    return this.db.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const closure = await tx.billingPeriodClosure.findUnique({
          where: { tenantId_periodKey: { tenantId, periodKey: month } },
        });
        const events = await tx.billableEvent.findMany({
          where: {
            tenantId,
            eventAt: { lt: period.end },
            orcaInvoiceLineBillableEventId: { none: {} },
          },
          select: { amountVnd: true },
          take: 10001,
        });
        const adjustments = await tx.sellerLedgerEntry.findMany({
          where: {
            tenantId,
            accountKind: 'OPERATING',
            entryType: { in: ['ADJUST', 'CLAIM_CREDIT'] },
            effectiveAt: { lt: period.end },
            invoiceAdjustmentLines: { none: {} },
          },
          select: { signedAmountVnd: true },
          take: 10001,
        });
        const billed = events
          .slice(0, 10000)
          .reduce((sum, e) => sum.plus(e.amountVnd), new Prisma.Decimal(0));
        const adjusted = adjustments
          .slice(0, 10000)
          .reduce(
            (sum, a) => sum.plus(a.signedAmountVnd),
            new Prisma.Decimal(0),
          );
        return {
          month,
          alreadyClosed: Boolean(closure),
          billableEventCount: Math.min(events.length, 10000),
          billableTotalVnd: billed.toFixed(0),
          adjustmentCount: Math.min(adjustments.length, 10000),
          adjustmentTotalVnd: adjusted.toFixed(0),
          hasMore: events.length > 10000 || adjustments.length > 10000,
        };
      },
    );
  }

  private async lock(tx: Tx, tenantId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'billing-cycle:' + tenantId},0))`;
  }

  private async workerScope(tx: Tx, tenantId: string): Promise<void> {
    const [scope] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT orca_billing_cycle_scope(${tenantId}::uuid) AS allowed`;
    if (!scope?.allowed)
      throw commercialError(
        'BILLING_WORKER_REQUIRED',
        'The dedicated scoped billing worker is required.',
        'AUTHORIZATION',
      );
  }

  private async issue(
    tx: Tx,
    tenantId: string,
    contractId: string,
    month: string,
    kind: InvoiceDocumentType,
    lines: SourceLine[],
    now: Date,
  ): Promise<string> {
    const id = randomUUID();
    const total = lines.reduce(
      (sum, line) => sum.plus(line.amountVnd),
      new Prisma.Decimal(0),
    );
    await tx.invoice.create({
      data: {
        id,
        tenantId,
        contractId,
        invoiceNo: `${kind === 'PLAN' ? 'SUB' : 'FUL'}-${month}-${id}`,
        documentType: kind,
        periodKey: month,
        status: 'DRAFT',
        dueOn: billingDueOn(now),
        totalVnd: total,
      },
    });
    await tx.invoiceLine.createMany({
      data: lines.map((line, i) => ({
        ...line,
        id: randomUUID(),
        tenantId,
        invoiceId: id,
        lineNo: i + 1,
        obligationPurpose: kind === 'PLAN' ? 'PLAN_FEE' : null,
      })),
    });
    if (kind === 'PLAN' && total.gt(0))
      await tx.paymentObligation.create({
        data: {
          id: randomUUID(),
          tenantId,
          contractId,
          invoiceId: id,
          purpose: 'PLAN_FEE',
          periodKey: month,
          amountDueVnd: total,
          dueOn: billingDueOn(now),
          status: 'OPEN',
          sourceReference: `SUBSCRIPTION:${contractId}:${month}`,
        },
      });
    // SERVICE amounts are already on OPERATING ledger; never debit or request payment twice.
    await tx.invoice.update({
      where: { id },
      data: { status: 'ISSUED', issuedAt: now },
    });
    await tx.outboxEvent.createMany({
      data: [
        {
          id: randomUUID(),
          tenantId,
          ownerScope: 'TENANT',
          aggregateType: 'invoice',
          aggregateId: id,
          type: 'invoice.issued',
          payload: {
            schemaVersion: 1,
            tenantId,
            invoiceId: id,
            documentType: kind,
            periodKey: month,
            totalVnd: total.toFixed(0),
          },
        },
      ],
    });
    return id;
  }
}
