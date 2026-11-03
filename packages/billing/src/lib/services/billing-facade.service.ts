import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  ApplicationError,
  SERVICE_FEE_UNITS,
  ServiceBillingPort,
  type RecordServiceFee,
  type RecordedServiceFee,
  type ServiceBillingEvidence,
} from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import {
  priceServiceQuantity,
  serviceQuantity,
} from '../domain/service-pricing';
import { servicePriceLine } from './service-tariff.service';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const BUSINESS_ZONE = 'Asia/Ho_Chi_Minh';
const SERVICE_CALCULATION_SNAPSHOT_VERSION = 2;

/** UC-120. Only the scoped worker DB role may execute this internal command. */
@Injectable()
export class BillingFacade extends ServiceBillingPort {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async record(
    input: RecordServiceFee,
    evidence: ServiceBillingEvidence,
  ): Promise<RecordedServiceFee> {
    const quantity = serviceQuantity(input.qty);
    if (
      !UUID.test(input.tenantId) ||
      !UUID.test(input.refId) ||
      !UUID.test(evidence.sourceEventId) ||
      !/^[A-Z][A-Z0-9_]{0,63}$/.test(input.refType) ||
      !Object.hasOwn(SERVICE_FEE_UNITS, input.type) ||
      (input.type !== 'STORAGE_M3_DAY' && !quantity.isInteger())
    )
      throw commercialError(
        'BILLING_INPUT_INVALID',
        'A typed service quantity and business reference are required.',
        'VALIDATION',
      );
    if (
      input.type === 'PICK_PACK_ORDER' &&
      (input.refType !== 'ORDER' || !quantity.equals(1))
    )
      throw commercialError(
        'PARENT_ORDER_REQUIRED',
        'Pick/pack metering requires exactly one parent order.',
        'VALIDATION',
      );

    return this.db.withSystemJobContext(
      'service_billing',
      'finance.create',
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM outbox_events WHERE id=${evidence.sourceEventId}::uuid AND tenant_id=${input.tenantId}::uuid FOR UPDATE`;
        const source = await tx.outboxEvent.findFirst({
          where: {
            id: evidence.sourceEventId,
            tenantId: input.tenantId,
            type: 'billing.service_requested',
            aggregateType: 'service_usage',
            aggregateId: input.refId,
            schemaVersion: 1,
          },
        });
        const payload = source?.payload;
        if (
          !source ||
          !payload ||
          typeof payload !== 'object' ||
          Array.isArray(payload) ||
          payload['tenantId'] !== input.tenantId ||
          payload['type'] !== input.type ||
          payload['refType'] !== input.refType ||
          payload['refId'] !== input.refId ||
          payload['qty'] !== input.qty ||
          typeof payload['eventAt'] !== 'string' ||
          typeof payload['contractId'] !== 'string' ||
          !UUID.test(payload['contractId'])
        )
          throw commercialError(
            'BILLING_SOURCE_MISMATCH',
            'A matching committed source intent is required.',
            'AUTHORIZATION',
          );
        const eventAt = new Date(payload['eventAt']);
        if (!Number.isFinite(eventAt.getTime()) || eventAt > source.createdAt)
          throw commercialError(
            'BILLING_EVENT_TIME_INVALID',
            'The service event must have occurred before its durable intent.',
            'VALIDATION',
          );
        if (
          input.type === 'PICK_PACK_ORDER' &&
          !['SALES', 'WITHDRAWAL'].includes(String(payload['orderKind']))
        )
          throw commercialError(
            'BILLING_ORDER_KIND_REQUIRED',
            'The committed source must identify the parent order kind.',
            'VALIDATION',
          );

        const period = new Intl.DateTimeFormat('en-CA', {
          timeZone: BUSINESS_ZONE,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(eventAt);
        const periodKey =
          input.type === 'STORAGE_M3_DAY' ? period : period.slice(0, 7);
        const businessDate = new Date(period + 'T00:00:00.000Z');
        const payloadHash = sha256(
          canonicalJson({
            tenantId: input.tenantId,
            type: input.type,
            refType: input.refType,
            refId: input.refId,
            qty: quantity.toString(),
            eventAt: eventAt.toISOString(),
            contractId: payload['contractId'],
            orderKind: payload['orderKind'] ?? null,
          }),
        );
        // One seller/period lock serializes the last included unit and business-key deduplication.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'service-meter:' + input.tenantId},0))`;
        const previous = await tx.billableEvent.findMany({
          where: {
            tenantId: input.tenantId,
            feeType: input.type,
            refType: input.refType,
            refId: input.refId,
            componentKey: { in: ['service-included-v1', 'service-charge-v1'] },
          },
          // Match the included-then-charge order returned on first commitment.
          orderBy: { componentKey: 'desc' },
        });
        if (previous.length) {
          if (
            previous.some(
              (row) =>
                !row.calculationSnapshot ||
                typeof row.calculationSnapshot !== 'object' ||
                Array.isArray(row.calculationSnapshot) ||
                row.calculationSnapshot['payloadHash'] !== payloadHash,
            )
          )
            throw commercialError(
              'BILLING_REPLAY_CONFLICT',
              'This service reference already has different immutable content.',
            );
          await tx.outboxEvent.update({
            where: { id: source.id },
            data: {
              status: 'PUBLISHED',
              publishedAt: new Date(),
              lastError: null,
            },
          });
          return {
            eventIds: previous.map((row) => row.id),
            amountVnd: previous
              .reduce(
                (sum, row) => sum.plus(row.amountVnd),
                new Prisma.Decimal(0),
              )
              .toFixed(0),
            isReplay: true,
          };
        }

        const contract = await tx.sellerContract.findFirst({
          where: {
            tenantId: input.tenantId,
            id: payload['contractId'],
            status: {
              in: ['ACCEPTED', 'CONFIRMED', 'TERMINATING', 'TERMINATED'],
            },
            effectiveFrom: { lte: businessDate },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: businessDate } }],
          },
        });
        if (!contract)
          throw commercialError(
            'BILLING_CONTRACT_UNAVAILABLE',
            'The historical source contract is unavailable.',
            'NOT_FOUND',
          );
        const waiting = await tx.sellerPlanChange.count({
          where: {
            tenantId: input.tenantId,
            contractId: contract.id,
            status: 'SCHEDULED',
            effectiveOn: { lte: businessDate },
          },
        });
        if (waiting)
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
            message:
              'Apply the scheduled plan change before pricing this source.',
            messageKey: 'commercial.BILLING_PLAN_CHANGE_PENDING',
            retryable: true,
          });
        const applied = await tx.sellerPlanChange.findFirst({
          where: {
            tenantId: input.tenantId,
            contractId: contract.id,
            status: 'APPLIED',
            effectiveOn: { lte: businessDate },
          },
          orderBy: [{ effectiveOn: 'desc' }, { createdAt: 'desc' }],
          select: { planVersionId: true },
        });
        const plan = await tx.servicePlanVersion.findUnique({
          where: { id: applied?.planVersionId ?? contract.planVersionId },
        });
        const tariff = await tx.serviceTariffVersion.findFirst({
          where: {
            id: contract.serviceTariffVersionId,
            status: { in: ['PUBLISHED', 'RETIRED'] },
            effectiveFrom: { lte: eventAt },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: eventAt } }],
          },
          include: { lines: true },
        });
        if (!plan || !tariff)
          throw commercialError(
            'BILLING_TARIFF_UNAVAILABLE',
            'The assigned plan and tariff must cover the original event time.',
            'VALIDATION',
          );
        const meter = await tx.serviceUsageMeter.findUnique({
          where: {
            tenantId_periodKey_feeType: {
              tenantId: input.tenantId,
              periodKey,
              feeType: input.type,
            },
          },
        });
        let allowance = new Prisma.Decimal(0);
        if (
          input.type === 'PICK_PACK_ORDER' &&
          payload['orderKind'] === 'SALES'
        )
          allowance = new Prisma.Decimal(plan.salesOrderAllowance);
        if (input.type === 'STORAGE_M3_DAY')
          allowance = plan.storageAllowanceM3;
        if (input.type === 'INBOUND_CARTON') {
          const included = plan.includedServices;
          if (
            !included ||
            typeof included !== 'object' ||
            Array.isArray(included) ||
            typeof included['inboundCartonAllowance'] !== 'string'
          )
            throw commercialError(
              'INBOUND_ALLOWANCE_UNCONFIGURED',
              'Configure the plan carton allowance before metering physical cartons.',
              'VALIDATION',
            );
          allowance = serviceQuantity(included['inboundCartonAllowance'], true);
          if (!allowance.isInteger())
            throw commercialError(
              'INBOUND_ALLOWANCE_UNCONFIGURED',
              'Carton allowances must be whole counts.',
              'VALIDATION',
            );
        }
        const used = meter?.quantity ?? new Prisma.Decimal(0);
        const remaining = Prisma.Decimal.max(0, allowance.minus(used));
        const priced = priceServiceQuantity(
          input.type,
          quantity.toString(),
          remaining.toString(),
          tariff.lines.map(servicePriceLine),
        );
        const eventIds: string[] = [];
        for (const component of [
          {
            key: 'service-included-v1',
            qty: priced.includedQty,
            price: '0',
            amount: '0',
            included: true,
          },
          {
            key: 'service-charge-v1',
            qty: priced.chargeableQty,
            price: priced.unitPriceVnd,
            amount: priced.amountVnd,
            included: false,
          },
        ]) {
          if (new Prisma.Decimal(component.qty).isZero()) continue;
          const eventId = randomUUID();
          await tx.billableEvent.create({
            data: {
              id: eventId,
              tenantId: input.tenantId,
              feeType: input.type,
              refType: input.refType,
              refId: input.refId,
              componentKey: component.key,
              eventAt,
              tariffVersionRef: tariff.id,
              serviceTariffVersionId: tariff.id,
              quantity: component.qty,
              unit: SERVICE_FEE_UNITS[input.type],
              unitPriceVnd: component.price,
              amountVnd: component.amount,
              calculationSnapshot: {
                schemaVersion: SERVICE_CALCULATION_SNAPSHOT_VERSION,
                payloadHash,
                sourceEventId: source.id,
                contractId: contract.id,
                planVersionId: plan.id,
                includedInPlan: component.included,
                totalQty: quantity.toString(),
                usageBefore: used.toString(),
                allowance: allowance.toString(),
                periodKey,
                businessTimezone: BUSINESS_ZONE,
                rounding: 'CEIL_VND',
                tariff: {
                  id: tariff.id,
                  code: tariff.code,
                  versionNo: tariff.versionNo,
                  effectiveFrom: tariff.effectiveFrom.toISOString(),
                  effectiveTo: tariff.effectiveTo?.toISOString() ?? null,
                  rate: { ...priced.appliedRate },
                },
              },
            },
          });
          if (new Prisma.Decimal(component.amount).gt(0))
            await tx.sellerLedgerEntry.create({
              data: {
                tenantId: input.tenantId,
                accountKind: 'OPERATING',
                entryType: 'FEE',
                signedAmountVnd: new Prisma.Decimal(component.amount).negated(),
                sourceType: 'BILLABLE_EVENT',
                sourceId: eventId,
                componentKey: 'service-fee-v1',
                effectiveAt: eventAt,
                postedAt: new Date(),
                evidenceRef: source.id,
              },
            });
          eventIds.push(eventId);
        }
        if (
          input.type !== 'PICK_PACK_ORDER' ||
          payload['orderKind'] === 'SALES'
        )
          await tx.serviceUsageMeter.upsert({
            where: {
              tenantId_periodKey_feeType: {
                tenantId: input.tenantId,
                periodKey,
                feeType: input.type,
              },
            },
            create: {
              tenantId: input.tenantId,
              periodKey,
              feeType: input.type,
              quantity,
            },
            update: { quantity: { increment: quantity } },
          });
        await tx.outboxEvent.update({
          where: { id: source.id },
          data: {
            status: 'PUBLISHED',
            publishedAt: new Date(),
            lastError: null,
          },
        });
        return { eventIds, amountVnd: priced.amountVnd, isReplay: false };
      },
      { tenantId: input.tenantId, jobId: evidence.sourceEventId },
    );
  }
}
