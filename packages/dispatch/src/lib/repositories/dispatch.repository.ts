import { createHash, randomUUID } from 'node:crypto';
import { packedMoney, type ChildMoneyEvidence } from '../domain/parcel-money';
import { Injectable } from '@nestjs/common';
import type {
  PackedReviewOffer,
  PackedReviewReason,
  PackedSellerDispatchTerms,
} from '../domain/packed-seller-dispatch-review';
import {
  MANUAL_DISPATCH_REJECTED,
  MANUAL_DISPATCH_REQUOTE,
} from '../domain/packed-seller-dispatch-review';
import { freightSaleVnd } from '../seller-freight/runtime/freight-markup.reader';
import { operationsRecoveryResult } from '@orca/shared';
import { Prisma, type Shipment } from '@prisma/client';
import {
  PrismaService,
  type OrcaSystemRlsContext,
  type OrcaDatabaseContext,
} from '@orca/db';
import {
  dispatchFailure,
  stableBookingReference,
  DISPATCH_JOB,
} from '../domain/dispatch-state';
import {
  parseDispatchSnapshot,
  type DispatchSnapshot,
} from '../domain/dispatch-snapshot';
import {
  AUTO_COD_CANDIDATE_REJECTED,
  AUTO_COD_MAX_INTENTS,
  AUTO_COD_REPRICE_REQUIRED,
  carrierOptionKey,
} from '../domain/auto-cod-quote';

type AutoDispatchSnapshot = Extract<DispatchSnapshot, { version: 3 }>;

export interface DispatchJobData {
  readonly tenantId: string;
  readonly packageId: string;
  readonly eventId?: string;
  readonly returnOrderId?: string;
}

export interface DispatchEventScan {
  readonly createdThrough: Date;
  readonly afterId?: string;
}
export interface DispatchLease {
  readonly shipment: Shipment;
  readonly token: string;
  readonly snapshot: DispatchSnapshot;
  readonly recover: boolean;
}
@Injectable()
export class DispatchRepository {
  async recoverException(tx: Prisma.TransactionClient, exceptionId: string) {
    const [result] = await tx.$queryRaw<
      { data: unknown }[]
    >`SELECT public.orca_dispatch_exception_recover(${exceptionId}::uuid) AS data`;
    return operationsRecoveryResult(result?.data);
  }
  constructor(private readonly db: PrismaService) {}

  async packedReviewTerms(
    job: DispatchJobData,
  ): Promise<PackedSellerDispatchTerms | null> {
    return this.db.withOrcaContext(this.context(job), async (tx) => {
      const [row] = await tx.$queryRaw<
        { terms: PackedSellerDispatchTerms | null }[]
      >`
        SELECT public.orca_read_packed_dispatch_terms() AS terms
      `;
      return row?.terms ?? null;
    });
  }

  async stagePackedReview(
    job: DispatchJobData,
    orderVersion: number,
    packingVersion: number,
    reason: PackedReviewReason,
    offers: readonly PackedReviewOffer[],
    expiresAt: Date,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const [row] = await tx.$queryRaw<{ staged: boolean }[]>`
        SELECT public.orca_stage_packed_dispatch_review(${orderVersion}::int, ${packingVersion}::int,
          ${reason}, ${JSON.stringify(offers)}::jsonb, ${expiresAt}::timestamptz) AS staged
      `;
        return row?.staged === true;
      },
    );
  }
  context(job: DispatchJobData): OrcaSystemRlsContext {
    if (job.returnOrderId && job.returnOrderId !== job.packageId)
      throw dispatchFailure('RETURN_IDENTITY_MISMATCH');
    return {
      actorScope: 'SYSTEM',
      systemJob: DISPATCH_JOB,
      jobId: job.packageId,
      tenantId: job.tenantId,
      action: 'shipment.read',
    };
  }
  async loadPacked(job: DispatchJobData) {
    return this.db.withOrcaContext(this.context(job), async (tx) => {
      const returnCase = job.returnOrderId
        ? await tx.returnOrder.findFirst({
            where: {
              id: job.returnOrderId,
              tenantId: job.tenantId,
              returnKind: 'POST_DELIVERY',
            },
            include: { orcaReturnLineReturnOrderId: true },
          })
        : null;
      if (
        job.returnOrderId &&
        (!returnCase ||
          (!returnCase.authorizedByPlatformUserId &&
            !returnCase.autoAuthorizedAt) ||
          !returnCase.reverseParcel ||
          returnCase.arrivedAt ||
          !['AUTHORIZED', 'IN_TRANSIT'].includes(returnCase.status))
      )
        throw dispatchFailure('AUTHORIZED_RETURN_REQUIRED');
      const packing = await tx.packingRecord.findFirst({
        where: {
          ...(returnCase
            ? { fulfillmentOrderId: returnCase.fulfillmentOrderId }
            : { id: job.packageId }),
          tenantId: job.tenantId,
        },
        include: {
          orcaFulfillmentOrder: {
            include: {
              parentOrder: true,
              items: { include: { orcaParentOrderItem: true } },
            },
          },
          orcaWarehouse: true,
        },
      });
      if (
        !packing ||
        !packing.packedAt ||
        !packing.contentVerifiedAt ||
        (!returnCase &&
          ![
            'PACKED',
            'LABEL_VERIFYING',
            'LABEL_CREATED',
            'PACKED_AWAITING_LABEL',
          ].includes(packing.orcaFulfillmentOrder.status))
      )
        throw dispatchFailure('PACKED_EVIDENCE_REQUIRED');
      const tenant = await tx.tenant.findFirst({
        where: { id: job.tenantId },
        select: { currentContractId: true },
      });
      if (!tenant?.currentContractId)
        throw dispatchFailure('CONTRACT_REQUIRED');
      const contract = await tx.sellerContract.findFirst({
        where: {
          id: tenant.currentContractId,
          tenantId: job.tenantId,
          // BR-59: standard acceptance does not require individual Admin confirmation.
          AND: [
            {
              OR: [
                { contractKind: 'STANDARD', status: 'ACCEPTED' },
                { status: { in: ['CONFIRMED', 'TERMINATING'] } },
              ],
            },
          ],
          effectiveFrom: { lte: new Date() },
          OR: [
            { effectiveTo: null },
            {
              effectiveTo: {
                gte: new Date(new Date().toISOString().slice(0, 10)),
              },
            },
          ],
        },
      });
      if (!contract) throw dispatchFailure('CONTRACT_REQUIRED');
      const cod = packing.orcaFulfillmentOrder.codAmount;
      if (!cod.isInteger() || cod.isNegative())
        throw dispatchFailure('INVALID_PACKED_COD');
      const moneyRows = returnCase
        ? []
        : await tx.$queryRaw<
            ChildMoneyEvidence[]
          >`SELECT * FROM orca_dispatch_order_amounts()`;
      const order = packing.orcaFulfillmentOrder.parentOrder;
      const isAutoCod =
        !returnCase && order.excelShipPolicy === 'CUSTOMER_CARRIER_QUOTE';
      const amounts = [
        order.codAmount,
        order.customerShippingFee,
        order.declaredValue,
      ];
      if (amounts.some((v) => !v.isInteger() || v.isNegative()))
        throw dispatchFailure('INVALID_PACKED_MONEY');
      // Return bookings carry no insurance; GHTK EXPRESS still requires a declared value of 1..20,000,000 VND.
      const money = returnCase
        ? { codVnd: '0', declaredValueVnd: '1' }
        : packedMoney(
            moneyRows,
            packing.fulfillmentOrderId,
            order.codAmount.toFixed(0),
            !isAutoCod && order.shippingFeePayer === 'RECIPIENT'
              ? order.customerShippingFee.toFixed(0)
              : '0',
            order.declaredValue.toFixed(0),
          );
      if (returnCase) {
        const raw = returnCase.reverseParcel as Record<string, unknown>;
        if (
          !['weightG', 'lengthCm', 'widthCm', 'heightCm'].every(
            (k) => Number.isSafeInteger(raw[k]) && Number(raw[k]) > 0,
          )
        )
          throw dispatchFailure('RETURN_MEASUREMENTS_REQUIRED');
        packing.actualWeightG = Number(raw['weightG']);
        packing.actualLengthCm = new Prisma.Decimal(Number(raw['lengthCm']));
        packing.actualWidthCm = new Prisma.Decimal(Number(raw['widthCm']));
        packing.actualHeightCm = new Prisma.Decimal(Number(raw['heightCm']));
      }
      return {
        packing,
        contract,
        isAutoCod,
        ...money,
        ...(returnCase ? { codVnd: '0', declaredValueVnd: '1' } : {}),
        returnCase,
      };
    });
  }
  /** Carrier account of the original delivered outbound parcel; null for non-return jobs. */
  async originalCarrierAccountId(job: DispatchJobData): Promise<string | null> {
    if (!job.returnOrderId) return null;
    return this.db.withOrcaContext(this.context(job), async (tx) => {
      const ret = await tx.returnOrder.findFirst({
        where: { id: job.returnOrderId, tenantId: job.tenantId },
        select: { fulfillmentOrderId: true },
      });
      if (!ret) return null;
      const original = await tx.shipment.findFirst({
        where: {
          tenantId: job.tenantId,
          fulfillmentOrderId: ret.fulfillmentOrderId,
          direction: 'OUTBOUND',
          deliveredAt: { not: null },
        },
        orderBy: { deliveredAt: 'desc' },
        select: { carrierAccountId: true },
      });
      return original?.carrierAccountId ?? null;
    });
  }
  async existing(job: DispatchJobData): Promise<Shipment | null> {
    return this.db.withOrcaContext(this.context(job), (tx) =>
      tx.shipment.findFirst({
        where: {
          tenantId: job.tenantId,
          NOT: {
            active: false,
            failureCode: {
              in: [MANUAL_DISPATCH_REQUOTE, MANUAL_DISPATCH_REJECTED],
            },
          },
          ...(job.returnOrderId
            ? { returnOrderId: job.returnOrderId }
            : {
                packingRecordId: job.packageId,
                direction: 'OUTBOUND' as const,
              }),
        },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }
  private async lock(
    tx: Prisma.TransactionClient,
    fulfillmentId: string,
  ): Promise<boolean> {
    const [parent] = await tx.$queryRaw<
      { ready: boolean }[]
    >`SELECT public.orca_dispatch_parent_ready(${fulfillmentId}::uuid) AS ready`;
    await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${fulfillmentId}::uuid FOR UPDATE`;
    return parent?.ready === true;
  }
  async createIntent(
    job: DispatchJobData,
    snapshot: DispatchSnapshot,
    rating: Prisma.InputJsonValue,
  ) {
    const loaded = await this.loadPacked(job);
    if (
      loaded.isAutoCod !== (snapshot.version === 3) ||
      loaded.codVnd !==
        (snapshot.autoCodFreeze?.goodsDueVnd ?? snapshot.codVnd) ||
      loaded.declaredValueVnd !== snapshot.declaredValueVnd
    )
      throw dispatchFailure('PACKED_MONEY_CHANGED');
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.create' },
      async (tx) => {
        const parentReady = await this.lock(
          tx,
          loaded.packing.fulfillmentOrderId,
        );
        // The cancellation gate governs outbound booking. An authorized reverse
        // case is separately locked and checked below against its delivered source.
        if (!loaded.returnCase && !parentReady)
          throw dispatchFailure('ORDER_BLOCKED');
        const existing = await tx.shipment.findFirst({
          where: {
            tenantId: job.tenantId,
            ...(job.returnOrderId
              ? { returnOrderId: job.returnOrderId }
              : {
                  packingRecordId: job.packageId,
                  direction: 'OUTBOUND' as const,
                }),
          },
          orderBy: { createdAt: 'desc' },
        });
        const reprepare =
          existing &&
          !existing.active &&
          [MANUAL_DISPATCH_REQUOTE, MANUAL_DISPATCH_REJECTED].includes(
            existing.failureCode ?? '',
          );
        if (existing && !reprepare) return existing;
        if (job.returnOrderId) {
          await tx.$executeRaw`SELECT public.orca_reverse_lock_source(${job.returnOrderId}::uuid)`;
          const source = await tx.returnOrder.findFirst({
            where: {
              id: job.returnOrderId,
              tenantId: job.tenantId,
              arrivedAt: null,
              status: { in: ['AUTHORIZED', 'IN_TRANSIT'] },
            },
          });
          if (!source) throw dispatchFailure('AUTHORIZED_RETURN_REQUIRED');
        }
        const current = await tx.packingRecord.findFirst({
          where: {
            id: loaded.packing.id,
            tenantId: job.tenantId,
            version: snapshot.packingVersion,
            packedAt: { not: null },
            contentVerifiedAt: { not: null },
          },
        });
        if (!current) throw dispatchFailure('PACKING_CHANGED');
        if (
          snapshot.version === 3 &&
          !(await this.matchesAutoFreeze(
            tx,
            job,
            current.fulfillmentOrderId,
            snapshot,
          ))
        )
          throw dispatchFailure('AUTO_COD_TERMS_CHANGED');
        const revision = reprepare
          ? (await tx.shipment.count({
              where: {
                tenantId: job.tenantId,
                packingRecordId: job.packageId,
                direction: 'OUTBOUND',
              },
            })) + 1
          : 1;
        return this.insertIntent(
          tx,
          job,
          current,
          snapshot,
          rating,
          revision,
          existing ? existing.version + 1 : 1,
        );
      },
    );
  }

  private async insertIntent(
    tx: Prisma.TransactionClient,
    job: DispatchJobData,
    packing: { id: string; warehouseId: string; fulfillmentOrderId: string },
    snapshot: DispatchSnapshot,
    rating: Prisma.InputJsonValue,
    revision = 1,
    version = 1,
  ) {
    const candidate = snapshot.candidates[0];
    if (!candidate) throw dispatchFailure('NO_ELIGIBLE_CARRIER');
    const snapshotJson = snapshot as unknown as Prisma.InputJsonValue;
    if (!job.returnOrderId)
      await tx.dispatchDecision.create({
        data: {
          tenantId: job.tenantId,
          fulfillmentOrderId: packing.fulfillmentOrderId,
          warehouseId: packing.warehouseId,
          selectedCarrierId: candidate.carrierId,
          selectedServiceId: candidate.serviceId,
          carrierAccountId: candidate.accountId,
          matchedRuleId: snapshot.ruleId,
          ruleVersion: snapshot.ruleVersion,
          kind: 'CARRIER',
          decisionVersion: revision,
          decisionReason: snapshot.ruleId
            ? 'MATCHED_CARRIER_RULE'
            : 'PLATFORM_DEFAULT',
          snapshot: snapshotJson,
        },
      });
    const ref = job.returnOrderId
      ? `orca-r-${job.returnOrderId}`
      : stableBookingReference(packing.id);
    return tx.shipment.create({
      data: {
        tenantId: job.tenantId,
        fulfillmentOrderId: packing.fulfillmentOrderId,
        packingRecordId: packing.id,
        warehouseId: packing.warehouseId,
        carrierId: candidate.carrierId,
        serviceId: candidate.serviceId,
        carrierAccountId: candidate.accountId,
        credentialId: null,
        bookingRef: revision > 1 ? `${ref}-${revision}` : ref,
        returnOrderId: job.returnOrderId ?? null,
        bookingState: 'INTENT',
        direction: job.returnOrderId ? 'RETURN' : 'OUTBOUND',
        active: true,
        status: 'BOOKING_PENDING',
        chargeableWeightG: candidate.chargeableWeightG,
        shippingFee: candidate.purchaseVnd,
        purchaseExpectedFeeVnd: candidate.purchaseVnd,
        sellerFreightSnapshotVnd: snapshot.sellerFeeVnd,
        codAmountVnd: snapshot.codVnd,
        ratingSnapshot: rating,
        dispatchSnapshot: snapshotJson,
        version,
      },
    });
  }

  private async matchesAutoFreeze(
    tx: Prisma.TransactionClient,
    job: DispatchJobData,
    fulfillmentId: string,
    snapshot: AutoDispatchSnapshot,
  ): Promise<boolean> {
    const freeze = snapshot.autoCodFreeze;
    const packing = await tx.packingRecord.findFirst({
      where: {
        id: job.packageId,
        tenantId: job.tenantId,
        fulfillmentOrderId: fulfillmentId,
        version: freeze.packingVersion,
        packedAt: { not: null },
        contentVerifiedAt: { not: null },
      },
      select: {
        orcaFulfillmentOrder: {
          select: {
            codAmount: true,
            status: true,
            parentOrder: {
              select: {
                excelShipPolicy: true,
                codAmount: true,
                declaredValue: true,
                version: true,
              },
            },
          },
        },
      },
    });
    const child = packing?.orcaFulfillmentOrder;
    const order = child?.parentOrder;
    if (
      !child ||
      order?.excelShipPolicy !== 'CUSTOMER_CARRIER_QUOTE' ||
      order.version !== freeze.orderVersion ||
      child.codAmount.toString() !== freeze.goodsDueVnd ||
      !['PACKED', 'LABEL_VERIFYING', 'PACKED_AWAITING_LABEL'].includes(
        child.status,
      )
    )
      return false;
    const moneyRows = await tx.$queryRaw<
      ChildMoneyEvidence[]
    >`SELECT * FROM orca_dispatch_order_amounts()`;
    const money = packedMoney(
      moneyRows,
      fulfillmentId,
      order.codAmount.toString(),
      '0',
      order.declaredValue.toString(),
    );
    return (
      money.codVnd === freeze.goodsDueVnd &&
      money.declaredValueVnd === snapshot.declaredValueVnd &&
      Date.parse(freeze.expiresAt) > Date.now()
    );
  }

  async rejectedAutoCandidates(job: DispatchJobData): Promise<Set<string>> {
    const rows = await this.db.withOrcaContext(this.context(job), (tx) =>
      tx.shipment.findMany({
        where: {
          tenantId: job.tenantId,
          packingRecordId: job.packageId,
          direction: 'OUTBOUND',
          failureCode: {
            in: [AUTO_COD_CANDIDATE_REJECTED, MANUAL_DISPATCH_REJECTED],
          },
        },
        select: { carrierAccountId: true, serviceId: true },
        take: AUTO_COD_MAX_INTENTS,
      }),
    );
    return new Set(
      rows.flatMap((row) =>
        row.carrierAccountId
          ? [
              carrierOptionKey({
                carrierAccountId: row.carrierAccountId,
                serviceId: row.serviceId,
              }),
            ]
          : [],
      ),
    );
  }

  async replaceAutoIntent(
    job: DispatchJobData,
    lease: DispatchLease,
    snapshot: AutoDispatchSnapshot,
    rating: Prisma.InputJsonValue,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease, true);
        if (
          row.bookingState !== 'INTENT' ||
          lease.snapshot.version !== 3 ||
          !row.warehouseId ||
          row.packingRecordId !== job.packageId
        )
          throw dispatchFailure('INVALID_CREATION_STATE');
        if (
          !(await this.matchesAutoFreeze(
            tx,
            job,
            row.fulfillmentOrderId,
            snapshot,
          ))
        )
          throw dispatchFailure('AUTO_COD_TERMS_CHANGED');
        const attempts = await tx.shipment.count({
          where: {
            tenantId: job.tenantId,
            packingRecordId: job.packageId,
            direction: 'OUTBOUND',
          },
        });
        if (attempts >= AUTO_COD_MAX_INTENTS)
          throw dispatchFailure('AUTO_COD_INTENTS_EXHAUSTED');
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'FAILED',
            active: false,
            leaseToken: null,
            leaseUntil: null,
            failureCode:
              row.failureCode === AUTO_COD_CANDIDATE_REJECTED
                ? AUTO_COD_CANDIDATE_REJECTED
                : AUTO_COD_REPRICE_REQUIRED,
            version: { increment: 1 },
          },
        });
        await PrismaService.applyOrcaContext(tx, {
          ...this.context(job),
          action: 'shipment.create',
        });
        return this.insertIntent(
          tx,
          job,
          {
            id: job.packageId,
            warehouseId: row.warehouseId,
            fulfillmentOrderId: row.fulfillmentOrderId,
          },
          snapshot,
          rating,
          attempts + 1,
          row.version + 1,
        );
      },
    );
  }
  async claim(job: DispatchJobData): Promise<DispatchLease | null> {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await tx.shipment.findFirst({
          where: {
            tenantId: job.tenantId,
            ...(job.returnOrderId
              ? { returnOrderId: job.returnOrderId }
              : {
                  packingRecordId: job.packageId,
                  direction: 'OUTBOUND' as const,
                }),
            active: true,
            // A cancellation that is already requested/uncertain owns the row; only the
            // dedicated claimCancel path may fence it, otherwise a booking retry could flip
            // a cancel intent into a fallback shipment.
            bookingState: { notIn: ['CANCEL_REQUESTED', 'CANCEL_UNKNOWN'] },
          },
          orderBy: { createdAt: 'desc' },
        });
        if (
          !row ||
          row.nextAttemptAt > new Date() ||
          (row.bookingState === 'CONFIRMED' && row.labelUrl) ||
          (row.bookingState === 'CONFIRMED' && row.labelRetryCount >= 5) ||
          (row.leaseUntil && row.leaseUntil > new Date())
        )
          return null;
        const parentReady = await this.lock(tx, row.fulfillmentOrderId);
        if (!parentReady && (!job.returnOrderId || row.direction !== 'RETURN'))
          return null;
        const snapshot = parseDispatchSnapshot(row.dispatchSnapshot);
        const token = randomUUID();
        const updated = await tx.shipment.updateMany({
          where: {
            id: row.id,
            tenantId: job.tenantId,
            version: row.version,
            OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
          },
          data: {
            leaseToken: token,
            leaseUntil: new Date(Date.now() + 60000),
            version: { increment: 1 },
          },
        });
        if (!updated.count) return null;
        return {
          shipment: { ...row, version: row.version + 1, leaseToken: token },
          token,
          snapshot,
          recover:
            row.bookingState === 'REQUESTED' || row.bookingState === 'UNKNOWN',
        };
      },
    );
  }
  private async owned(
    tx: Prisma.TransactionClient,
    lease: DispatchLease,
    requireParentReady = false,
  ) {
    const ready = await this.lock(tx, lease.shipment.fulfillmentOrderId);
    if (requireParentReady && !ready) throw dispatchFailure('ORDER_BLOCKED');
    const row = await tx.shipment.findFirst({
      where: {
        id: lease.shipment.id,
        tenantId: lease.shipment.tenantId,
        leaseToken: lease.token,
        active: true,
        ...(requireParentReady ? { leaseUntil: { gt: new Date() } } : {}),
      },
    });
    if (!row) throw dispatchFailure('STALE_DISPATCH_LEASE');
    return row;
  }

  private async releaseAutoLease(
    tx: Prisma.TransactionClient,
    row: Shipment,
    failureCode: string | null,
    delayMs: number,
    incrementRetry = false,
  ) {
    await tx.shipment.update({
      where: { id: row.id },
      data: {
        failureCode,
        nextAttemptAt: new Date(Date.now() + delayMs),
        leaseToken: null,
        leaseUntil: null,
        version: { increment: 1 },
        ...(incrementRetry ? { retryCount: { increment: 1 } } : {}),
      },
    });
  }

  private async passesAutoCodHold(tx: Prisma.TransactionClient, row: Shipment) {
    const [gate] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_dispatch_auto_cod_gate(${row.id}::uuid) AS allowed`;
    if (gate?.allowed === true) return true;
    // Owner confirmation advances next_attempt_at; the periodic check observes policy changes.
    await this.releaseAutoLease(tx, row, null, 300_000);
    return false;
  }

  async canRefreshAutoHold(job: DispatchJobData, lease: DispatchLease) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease, true);
        if (lease.snapshot.version !== 3 || row.bookingState !== 'INTENT')
          throw dispatchFailure('INVALID_CREATION_STATE');
        return this.passesAutoCodHold(tx, row);
      },
    );
  }

  async deferAutoReprice(
    job: DispatchJobData,
    lease: DispatchLease,
    reason: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease, true);
        if (lease.snapshot.version !== 3 || row.bookingState !== 'INTENT')
          throw dispatchFailure('INVALID_CREATION_STATE');
        const repriceReason =
          row.failureCode === AUTO_COD_CANDIDATE_REJECTED
            ? AUTO_COD_CANDIDATE_REJECTED
            : AUTO_COD_REPRICE_REQUIRED;
        if (
          row.retryCount < 3 &&
          reason !== 'DISPATCH.AUTO_COD_INTENTS_EXHAUSTED'
        ) {
          await this.releaseAutoLease(
            tx,
            row,
            repriceReason,
            30_000 * 2 ** row.retryCount,
            true,
          );
          return;
        }
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'FAILED',
            active: false,
            failureCode: repriceReason,
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        await tx.fulfillmentOrder.update({
          where: { id: row.fulfillmentOrderId },
          data: { status: 'PACKED_AWAITING_LABEL', version: { increment: 1 } },
        });
        await this.exception(tx, row, reason);
      },
    );
  }

  async requested(
    job: DispatchJobData,
    lease: DispatchLease,
    requestHash: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(
          tx,
          lease,
          lease.snapshot.version === 3 ||
            lease.snapshot.manualQuoteExpiresAt !== undefined,
        );
        if (row.bookingState !== 'INTENT')
          throw dispatchFailure('INVALID_CREATION_STATE');
        if (
          lease.snapshot.manualQuoteExpiresAt &&
          Date.parse(lease.snapshot.manualQuoteExpiresAt) <= Date.now()
        ) {
          if (
            !(await this.reopenManualDispatch(tx, row, MANUAL_DISPATCH_REQUOTE))
          )
            throw dispatchFailure('STALE_DISPATCH_LEASE');
          return null;
        }
        if (lease.snapshot.version === 3) {
          if (
            row.failureCode === AUTO_COD_CANDIDATE_REJECTED ||
            row.failureCode === AUTO_COD_REPRICE_REQUIRED ||
            !(await this.matchesAutoFreeze(
              tx,
              job,
              row.fulfillmentOrderId,
              lease.snapshot,
            ))
          ) {
            await this.releaseAutoLease(
              tx,
              row,
              row.failureCode === AUTO_COD_CANDIDATE_REJECTED
                ? AUTO_COD_CANDIDATE_REJECTED
                : AUTO_COD_REPRICE_REQUIRED,
              0,
            );
            return null;
          }
          if (!(await this.passesAutoCodHold(tx, row))) return null;
          // The gate now holds the packing row until this transaction records REQUESTED.
          if (
            !(await this.matchesAutoFreeze(
              tx,
              job,
              row.fulfillmentOrderId,
              lease.snapshot,
            ))
          ) {
            await this.releaseAutoLease(tx, row, AUTO_COD_REPRICE_REQUIRED, 0);
            return null;
          }
        }
        const attemptNo =
          (await tx.dispatchAttempt.count({
            where: {
              tenantId: job.tenantId,
              fulfillmentOrderId: row.fulfillmentOrderId,
            },
          })) + 1;
        const attempt = await tx.dispatchAttempt.create({
          data: {
            tenantId: job.tenantId,
            fulfillmentOrderId: row.fulfillmentOrderId,
            warehouseId: row.warehouseId,
            carrierId: row.carrierId,
            carrierAccountId: row.carrierAccountId,
            credentialId: null,
            attemptNo,
            isFallback:
              row.candidateIndex > 0 ||
              (lease.snapshot.version === 3 &&
                row.bookingRef !== stableBookingReference(job.packageId)),
            outcome: 'UNKNOWN',
            durationMs: 0,
            bookingState: 'REQUESTED',
            bookingRef: row.bookingRef,
            requestHash,
            fencingToken: lease.token,
          },
        });
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'REQUESTED',
            ...(lease.snapshot.version === 3
              ? { leaseUntil: new Date(Date.now() + 60_000) }
              : {}),
          },
        });
        return attempt.id;
      },
    );
  }
  private async finishAttempt(
    tx: Prisma.TransactionClient,
    job: DispatchJobData,
    lease: DispatchLease,
    id: string,
    data: Pick<
      Prisma.DispatchAttemptUpdateManyMutationInput,
      'outcome' | 'bookingState' | 'lookupEvidence'
    >,
  ): Promise<void> {
    const where = { id, tenantId: job.tenantId, fencingToken: lease.token };
    const attempt = await tx.dispatchAttempt.findFirst({
      where,
      select: { createdAt: true },
    });
    if (!attempt) throw dispatchFailure('STALE_DISPATCH_LEASE');
    await tx.dispatchAttempt.updateMany({
      where,
      data: {
        ...data,
        durationMs: Math.min(
          2147483647,
          Math.max(0, Date.now() - attempt.createdAt.getTime()),
        ),
      },
    });
  }
  async defer(
    job: DispatchJobData,
    lease: DispatchLease,
    reason: string,
    unknown: boolean,
    delayMs: number,
    attemptId?: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: unknown ? 'UNKNOWN' : row.bookingState,
            verifyCount: unknown ? { increment: 1 } : row.verifyCount,
            failureCode: reason,
            nextAttemptAt: new Date(Date.now() + delayMs),
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        if (unknown && !job.returnOrderId)
          await tx.fulfillmentOrder.update({
            where: { id: row.fulfillmentOrderId },
            data: { status: 'LABEL_VERIFYING', version: { increment: 1 } },
          });
        if (attemptId)
          await this.finishAttempt(tx, job, lease, attemptId, {
            outcome: unknown ? 'UNKNOWN' : 'HTTP_ERROR',
            bookingState: unknown ? 'UNKNOWN' : 'FAILED',
          });
        if (
          row.verifyCount === 4 ||
          (!unknown && reason === 'DISPATCH.BREAKER_UNAVAILABLE')
        )
          await this.exception(tx, row, reason);
      },
    );
  }
  async failure(
    job: DispatchJobData,
    lease: DispatchLease,
    reason: string,
    delayMs: number | null,
    attemptId?: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (row.bookingState === 'UNKNOWN' || row.bookingState === 'CONFIRMED')
          throw dispatchFailure('UNCERTAIN_OR_CONFIRMED_BOOKING');
        if (attemptId)
          await this.finishAttempt(tx, job, lease, attemptId, {
            outcome: 'HTTP_ERROR',
            bookingState: 'FAILED',
            ...(lease.snapshot.version === 3
              ? { lookupEvidence: { kind: 'DEFINITE_FAILURE', reason } }
              : {}),
          });
        if (delayMs !== null) {
          await tx.shipment.update({
            where: { id: row.id },
            data: {
              bookingState: 'INTENT',
              retryCount: { increment: 1 },
              failureCode: reason,
              nextAttemptAt: new Date(Date.now() + delayMs),
              leaseToken: null,
              leaseUntil: null,
              version: { increment: 1 },
            },
          });
          return;
        }
        if (
          !job.returnOrderId &&
          reason === 'DISPATCH.CARRIER_REJECTED' &&
          (await this.reopenManualDispatch(tx, row, MANUAL_DISPATCH_REJECTED))
        )
          return;
        if (lease.snapshot.version === 3) {
          // This booking is known absent. Keep the durable slot discoverable until its replacement is ready.
          await tx.shipment.update({
            where: { id: row.id },
            data: {
              bookingState: 'INTENT',
              retryCount: 0,
              failureCode: AUTO_COD_CANDIDATE_REJECTED,
              nextAttemptAt: new Date(),
              leaseToken: null,
              leaseUntil: null,
              version: { increment: 1 },
            },
          });
          return;
        }
        const nextIndex = row.candidateIndex + 1;
        const candidate = lease.snapshot.candidates[nextIndex];
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'FAILED',
            active: false,
            failureCode: reason,
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        if (!candidate) {
          if (!job.returnOrderId)
            await tx.fulfillmentOrder.update({
              where: { id: row.fulfillmentOrderId },
              data: {
                status: 'PACKED_AWAITING_LABEL',
                version: { increment: 1 },
              },
            });
          await this.exception(tx, row, reason);
          return;
        }
        if (!job.returnOrderId)
          await tx.fulfillmentOrder.update({
            where: { id: row.fulfillmentOrderId },
            data: { status: 'PACKED', version: { increment: 1 } },
          });
        await tx.shipment.create({
          data: {
            tenantId: row.tenantId,
            fulfillmentOrderId: row.fulfillmentOrderId,
            packingRecordId: row.packingRecordId,
            warehouseId: row.warehouseId,
            carrierId: candidate.carrierId,
            serviceId: candidate.serviceId,
            carrierAccountId: candidate.accountId,
            credentialId: null,
            bookingRef: row.bookingRef,
            bookingState: 'INTENT',
            direction: row.direction,
            returnOrderId: row.returnOrderId,
            active: true,
            status: 'BOOKING_PENDING',
            chargeableWeightG: candidate.chargeableWeightG,
            shippingFee: candidate.purchaseVnd,
            purchaseExpectedFeeVnd: candidate.purchaseVnd,
            sellerFreightSnapshotVnd:
              lease.snapshot.version === 2
                ? freightSaleVnd(
                    candidate.purchaseVnd,
                    lease.snapshot.freightMarkupVnd ?? '0',
                  )
                : row.sellerFreightSnapshotVnd,
            codAmountVnd: row.codAmountVnd,
            ratingSnapshot: row.ratingSnapshot ?? Prisma.JsonNull,
            dispatchSnapshot:
              lease.snapshot.version === 2
                ? ({
                    ...lease.snapshot,
                    sellerFeeVnd: freightSaleVnd(
                      candidate.purchaseVnd,
                      lease.snapshot.freightMarkupVnd ?? '0',
                    ),
                  } as unknown as Prisma.InputJsonValue)
                : (row.dispatchSnapshot ?? Prisma.JsonNull),
            candidateIndex: nextIndex,
          },
        });
      },
    );
  }

  async refreshManualDispatch(job: DispatchJobData, lease: DispatchLease) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) =>
        this.reopenManualDispatch(
          tx,
          await this.owned(tx, lease, true),
          MANUAL_DISPATCH_REQUOTE,
        ),
    );
  }

  private async reopenManualDispatch(
    tx: Prisma.TransactionClient,
    shipment: Shipment,
    reason: string,
  ) {
    const [row] = await tx.$queryRaw<{ reopened: boolean }[]>`
      SELECT public.orca_reopen_manual_dispatch(${shipment.id}::uuid, ${shipment.leaseToken}::uuid, ${reason}) AS reopened
    `;
    return row?.reopened === true;
  }
  /**
   * Fences a confirmed booking as CANCEL_REQUESTED before any carrier call. CANCEL_UNKNOWN and an
   * expired CANCEL_REQUESTED lease are retried here: carrier cancellation is idempotent by reference.
   */
  async claimCancel(
    job: DispatchJobData,
  ): Promise<{ lease: DispatchLease; attemptId: string } | null> {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await tx.shipment.findFirst({
          where: {
            tenantId: job.tenantId,
            // Bind the cancel intent to one direction: an OUTBOUND job may only cancel its
            // outbound booking and a RETURN job only the reverse booking created for its return.
            ...(job.returnOrderId
              ? {
                  returnOrderId: job.returnOrderId,
                  direction: 'RETURN' as const,
                }
              : {
                  packingRecordId: job.packageId,
                  direction: 'OUTBOUND' as const,
                }),
            active: true,
            trackingNumber: { not: null },
            bookingState: {
              in: ['CONFIRMED', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN'],
            },
          },
          orderBy: { createdAt: 'desc' },
        });
        const now = new Date();
        if (
          !row ||
          !row.bookingRef ||
          (row.bookingState !== 'CONFIRMED' && row.nextAttemptAt > now) ||
          (row.leaseUntil && row.leaseUntil > now)
        )
          return null;
        // Staff may receive the parcel (return ARRIVED) between the operator request and this
        // worker claim. Lock and re-check the return case before any carrier call; an arrived or
        // otherwise ineligible return supersedes the cancel intent instead of reversing freight.
        if (
          row.direction === 'RETURN' &&
          !(await this.reverseCancelEligible(tx, job, row))
        )
          return null;
        const snapshot = parseDispatchSnapshot(row.dispatchSnapshot);
        const token = randomUUID();
        const updated = await tx.shipment.updateMany({
          where: {
            id: row.id,
            tenantId: job.tenantId,
            version: row.version,
            OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
          },
          data: {
            bookingState: 'CANCEL_REQUESTED',
            leaseToken: token,
            leaseUntil: new Date(now.getTime() + 60000),
            version: { increment: 1 },
          },
        });
        if (!updated.count) return null;
        const attempt = await tx.dispatchAttempt.create({
          data: {
            tenantId: job.tenantId,
            fulfillmentOrderId: row.fulfillmentOrderId,
            warehouseId: row.warehouseId,
            carrierId: row.carrierId,
            carrierAccountId: row.carrierAccountId,
            credentialId: null,
            attemptNo:
              (await tx.dispatchAttempt.count({
                where: {
                  tenantId: job.tenantId,
                  fulfillmentOrderId: row.fulfillmentOrderId,
                },
              })) + 1,
            isFallback: row.candidateIndex > 0,
            outcome: 'UNKNOWN',
            durationMs: 0,
            bookingState: 'CANCEL_REQUESTED',
            bookingRef: row.bookingRef,
            requestHash: createHash('sha256')
              .update(`cancel:${row.bookingRef}`)
              .digest('hex'),
            fencingToken: token,
          },
        });
        return {
          lease: {
            shipment: {
              ...row,
              bookingState: 'CANCEL_REQUESTED',
              version: row.version + 1,
              leaseToken: token,
            },
            token,
            snapshot,
            recover: false,
          },
          attemptId: attempt.id,
        };
      },
    );
  }
  /** True when an operator has asked to cancel this package's active waybill. */
  async hasCancelIntent(job: DispatchJobData): Promise<boolean> {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.read' },
      async (tx) =>
        (await tx.shipment.count({
          where: {
            tenantId: job.tenantId,
            ...(job.returnOrderId
              ? {
                  returnOrderId: job.returnOrderId,
                  direction: 'RETURN' as const,
                }
              : {
                  packingRecordId: job.packageId,
                  direction: 'OUTBOUND' as const,
                }),
            active: true,
            bookingState: { in: ['CANCEL_REQUESTED', 'CANCEL_UNKNOWN'] },
          },
        })) > 0,
    );
  }
  /**
   * Re-check a reverse cancel immediately before the carrier call (the claim lease can outlive a
   * concurrent return arrival). Returns false and supersedes the intent when the return case has
   * already arrived/handed over, so the worker must not call the carrier or reverse freight.
   */
  async cancelStillEligible(lease: DispatchLease): Promise<boolean> {
    const packageId =
      lease.shipment.returnOrderId ?? lease.shipment.packingRecordId;
    if (!packageId) throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
    return this.db.withOrcaContext(
      {
        ...this.context({
          tenantId: lease.shipment.tenantId,
          packageId,
          ...(lease.shipment.returnOrderId
            ? { returnOrderId: lease.shipment.returnOrderId }
            : {}),
        }),
        action: 'shipment.update',
      },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (row.direction !== 'RETURN') return true;
        return this.reverseCancelEligible(
          tx,
          {
            tenantId: row.tenantId,
            packageId: row.returnOrderId ?? row.id,
            ...(row.returnOrderId ? { returnOrderId: row.returnOrderId } : {}),
          },
          row,
        );
      },
    );
  }

  /**
   * Locks the return case and verifies the reverse cancellation preconditions. When the case is
   * no longer cancelable it rotates the shipment back to CONFIRMED and raises one operational
   * exception; the caller must then skip the carrier call.
   */
  private async reverseCancelEligible(
    tx: Prisma.TransactionClient,
    job: DispatchJobData,
    row: Shipment,
  ): Promise<boolean> {
    if (!row.returnOrderId)
      return this.supersedeReverseCancel(
        tx,
        row,
        'DISPATCH.RETURN_CANCEL_SOURCE_MISMATCH',
      );
    // The worker role intentionally lacks UPDATE on return_orders; a narrow SECURITY DEFINER
    // function performs the read-and-lock under the caller's own dispatch_booking job identity.
    const [returnCase] = await tx.$queryRaw<
      {
        arrived_at: Date | null;
        status: string;
        authorized: boolean;
        has_parcel: boolean;
      }[]
    >`SELECT * FROM public.orca_reverse_cancel_eligibility(
       ${row.returnOrderId}::uuid, ${job.tenantId}::uuid, ${row.warehouseId}::uuid)`;
    const eligible =
      row.pickedUpAt === null &&
      row.deliveredAt === null &&
      returnCase !== undefined &&
      returnCase.arrived_at === null &&
      (returnCase.status === 'AUTHORIZED' ||
        returnCase.status === 'IN_TRANSIT') &&
      returnCase.authorized &&
      returnCase.has_parcel;
    if (eligible) return true;
    return this.supersedeReverseCancel(
      tx,
      row,
      returnCase?.arrived_at !== null
        ? 'DISPATCH.CANCEL_SUPERSEDED_BY_ARRIVAL'
        : 'DISPATCH.CANCEL_SUPERSEDED_BY_RETURN_STATE',
    );
  }

  private async supersedeReverseCancel(
    tx: Prisma.TransactionClient,
    row: Shipment,
    reason: string,
  ): Promise<false> {
    const updated = await tx.shipment.updateMany({
      where: {
        id: row.id,
        tenantId: row.tenantId,
        version: row.version,
        // CAS against the exact state observed: CONFIRMED when arrival raced the first claim,
        // or CANCEL_REQUESTED/CANCEL_UNKNOWN when the worker already fenced the intent.
        bookingState: row.bookingState,
      },
      data: {
        bookingState: 'CONFIRMED',
        failureCode: reason,
        leaseToken: null,
        leaseUntil: null,
        nextAttemptAt: new Date(),
        version: { increment: 1 },
      },
    });
    if (updated.count === 1) await this.exception(tx, row, reason);
    return false;
  }

  /**
   * Operator entry (UC-101): the SQL function re-checks role, warehouse assignment and the
   * not-handed-over precondition, and only moves CONFIRMED -> CANCEL_REQUESTED.
   */
  async requestCancel(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<
    'REQUESTED' | 'ALREADY_REQUESTED' | 'ALREADY_CANCELLED' | 'RETRY_SCHEDULED'
  > {
    try {
      const rows = await this.db.withOrcaActor(
        { ...context, action: 'shipment.update' },
        (tx) =>
          tx.$queryRaw<
            { result: string }[]
          >`SELECT orca_request_waybill_cancel(${id}::uuid) AS result`,
      );
      const result = rows[0]?.result;
      if (
        result === 'REQUESTED' ||
        result === 'ALREADY_REQUESTED' ||
        result === 'ALREADY_CANCELLED' ||
        result === 'RETRY_SCHEDULED'
      )
        return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.includes('SHIPMENT_NOT_FOUND'))
        throw dispatchFailure('SHIPMENT_NOT_FOUND');
      if (message.includes('SHIPMENT_NOT_CANCELLABLE'))
        throw dispatchFailure('CANCELLATION_NOT_ALLOWED');
      throw error;
    }
    throw dispatchFailure('INVALID_CANCELLATION_RESULT');
  }
  /** The carrier positively confirmed cancellation; only now does the booking slot reopen. */
  async cancelConfirmed(
    job: DispatchJobData,
    lease: DispatchLease,
    attemptId: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (row.bookingState !== 'CANCEL_REQUESTED')
          throw dispatchFailure('INVALID_CANCELLATION_STATE');
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'CANCELLED',
            status: 'CANCELLED',
            active: false,
            cancelledAt: new Date(),
            failureCode: null,
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        await this.finishAttempt(tx, job, lease, attemptId, {
          outcome: 'SUCCESS',
          bookingState: 'CANCELLED',
        });
        // The seller's freight fee for a cancelled waybill is voided once, in the same transaction.
        await tx.$queryRaw`SELECT orca_dispatch_void_freight(${row.id}::uuid)`;
      },
    );
  }
  /**
   * Outcome unknown: the carrier may have cancelled. The booking stays active (no new slot, no
   * stock or fee reversal) and is retried; repeated uncertainty raises an operational exception.
   */
  async cancelUnknown(
    job: DispatchJobData,
    lease: DispatchLease,
    attemptId: string,
    reason: string,
    delayMs: number,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'CANCEL_UNKNOWN',
            verifyCount: { increment: 1 },
            failureCode: reason,
            nextAttemptAt: new Date(Date.now() + delayMs),
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        await this.finishAttempt(tx, job, lease, attemptId, {
          outcome: 'CANCEL_UNKNOWN',
          bookingState: 'CANCEL_UNKNOWN',
        });
        if (row.verifyCount >= 4) await this.exception(tx, row, reason);
      },
    );
  }
  /**
   * Definite non-cancellation (e.g. carrier already started handover): the booking stays CONFIRMED
   * and an operational exception asks a human to decide. Nothing is reversed.
   */
  async cancelRefused(
    job: DispatchJobData,
    lease: DispatchLease,
    attemptId: string,
    reason: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'CONFIRMED',
            failureCode: reason,
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        await this.finishAttempt(tx, job, lease, attemptId, {
          outcome: 'HTTP_ERROR',
          bookingState: 'CONFIRMED',
        });
        await this.exception(tx, row, reason);
      },
    );
  }
  private async exception(
    tx: Prisma.TransactionClient,
    row: Shipment,
    reason: string,
  ) {
    const existing = await tx.operationalException.findFirst({
      where: {
        tenantId: row.tenantId,
        aggregateType: 'shipment',
        aggregateId: row.id,
        reasonCode: reason,
        status: { not: 'RESOLVED' },
      },
    });
    if (existing) return;
    await tx.operationalException.create({
      data: {
        tenantId: row.tenantId,
        warehouseId: row.warehouseId,
        aggregateType: 'shipment',
        aggregateId: row.id,
        reasonCode: reason,
        status: 'OPEN',
        correlationId: row.bookingRef ?? row.id,
        evidenceRefs: {
          shipmentId: row.id,
          packingRecordId: row.packingRecordId,
        },
      },
    });
  }
  async absent(
    job: DispatchJobData,
    lease: DispatchLease,
    evidenceCode: string,
  ) {
    if (!/^[A-Z0-9_.-]{1,100}$/.test(evidenceCode))
      throw dispatchFailure('ABSENCE_EVIDENCE_REQUIRED');
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (!['UNKNOWN', 'REQUESTED'].includes(row.bookingState))
          throw dispatchFailure('INVALID_VERIFICATION_STATE');
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'INTENT',
            leaseToken: null,
            leaseUntil: null,
            nextAttemptAt: new Date(),
            version: { increment: 1 },
            failureCode: null,
          },
        });
        await tx.dispatchAttempt.updateMany({
          where: {
            tenantId: job.tenantId,
            fulfillmentOrderId: row.fulfillmentOrderId,
            carrierId: row.carrierId,
            bookingRef: row.bookingRef,
            bookingState: { in: ['UNKNOWN', 'REQUESTED'] },
          },
          data: {
            bookingState: 'FAILED',
            lookupEvidence: {
              kind: 'ABSENT',
              evidenceCode,
              verifiedAt: new Date().toISOString(),
            },
          },
        });
      },
    );
  }
  async confirm(
    job: DispatchJobData,
    lease: DispatchLease,
    trackingNumber: string,
    attemptId?: string,
    chargedFeeVnd?: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (row.trackingNumber && row.trackingNumber !== trackingNumber)
          throw dispatchFailure('TRACKING_CONFLICT');
        // API-priced parcels bill the fee the carrier reported for the created
        // waybill; the prebooking quote stays frozen as evidence. It is written once
        // (orca_shipment_charged_fee_guard), so a replayed confirmation keeps the first fee.
        // Without a reported fee, or for legacy tariff snapshots, the frozen quote is billed.
        const quotedFeeVnd = lease.snapshot.sellerFeeVnd;
        // An already confirmed row has posted its billable event; never re-price it on replay.
        const reportedFeeVnd =
          row.bookingState !== 'CONFIRMED' &&
          lease.snapshot.version >= 2 &&
          chargedFeeVnd !== undefined &&
          /^[1-9]\d{0,17}$/.test(chargedFeeVnd)
            ? chargedFeeVnd
            : null;
        const recordedFeeVnd = row.carrierChargedFeeVnd?.toFixed(0) ?? null;
        const carrierFee = recordedFeeVnd ?? reportedFeeVnd;
        const billedFeeVnd = carrierFee
          ? freightSaleVnd(carrierFee, lease.snapshot.freightMarkupVnd ?? '0')
          : quotedFeeVnd;
        const bookingFee = reportedFeeVnd
          ? {
              kind: 'BOOKING_FEE',
              chargedFeeVnd: reportedFeeVnd,
              quotedFeeVnd,
              billedFeeVnd,
              source: 'CARRIER_CREATE_OR_LOOKUP',
            }
          : null;
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            bookingState: 'CONFIRMED',
            trackingNumber,
            status: 'LABEL_CREATED',
            failureCode: null,
            ...(recordedFeeVnd === null && reportedFeeVnd !== null
              ? { carrierChargedFeeVnd: reportedFeeVnd }
              : {}),
          },
        });
        if (!job.returnOrderId)
          await tx.fulfillmentOrder.update({
            where: { id: row.fulfillmentOrderId },
            data: { status: 'LABEL_CREATED', version: { increment: 1 } },
          });
        if (attemptId)
          await this.finishAttempt(tx, job, lease, attemptId, {
            outcome: 'SUCCESS',
            bookingState: 'CONFIRMED',
            ...(bookingFee ? { lookupEvidence: bookingFee } : {}),
          });
        else
          await tx.dispatchAttempt.updateMany({
            where: {
              tenantId: job.tenantId,
              fulfillmentOrderId: row.fulfillmentOrderId,
              carrierId: row.carrierId,
              bookingRef: row.bookingRef,
              bookingState: { in: ['REQUESTED', 'UNKNOWN'] },
            },
            data: {
              outcome: 'SUCCESS',
              bookingState: 'CONFIRMED',
              lookupEvidence: {
                kind: 'FOUND',
                trackingNumber,
                verifiedAt: new Date().toISOString(),
                ...(bookingFee ? { bookingFee } : {}),
              },
            },
          });
        await tx.billableEvent.createMany({
          data: {
            tenantId: row.tenantId,
            feeType: 'FREIGHT',
            refType: job.returnOrderId ? 'RETURN_ORDER' : 'PACKING_RECORD',
            refId: job.packageId,
            componentKey: job.returnOrderId
              ? 'return-freight'
              : 'outbound-freight',
            eventAt: new Date(),
            tariffVersionRef: lease.snapshot.freightTariffId,
            freightTariffVersionId: lease.snapshot.freightTariffId,
            quantity: '1',
            unit: 'PARCEL',
            unitPriceVnd: billedFeeVnd,
            amountVnd: billedFeeVnd,
            calculationSnapshot: row.ratingSnapshot ?? {},
          },
          skipDuplicates: true,
        });
        await tx.$queryRaw`SELECT * FROM public.orca_dispatch_post_freight()`;
      },
    );
  }
  async postFreight(job: DispatchJobData): Promise<void> {
    await this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        await tx.$queryRaw`SELECT * FROM public.orca_dispatch_post_freight()`;
      },
    );
  }
  async labelSaved(job: DispatchJobData, lease: DispatchLease, key: string) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (row.bookingState !== 'CONFIRMED')
          throw dispatchFailure('LABEL_REQUIRES_CONFIRMED_BOOKING');
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            labelUrl: key,
            labelRetryCount: 0,
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
            failureCode: null,
          },
        });
        if (job.eventId)
          await tx.outboxEvent.updateMany({
            where: {
              id: job.eventId,
              tenantId: job.tenantId,
              type: job.returnOrderId
                ? 'return.reverse_requested'
                : 'package.packed',
              aggregateId: job.packageId,
            },
            data: { status: 'PUBLISHED', publishedAt: new Date() },
          });
        await tx.$executeRaw`SELECT public.orca_dispatch_resolve_label_exception(${row.id}::uuid, 'AUTO:LABEL_READY')`;
      },
    );
  }
  async deferLabel(
    job: DispatchJobData,
    lease: DispatchLease,
    reason: string,
    delayMs: number,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const row = await this.owned(tx, lease);
        if (row.bookingState !== 'CONFIRMED' || row.labelUrl)
          throw dispatchFailure('LABEL_RETRY_REQUIRES_CONFIRMED_BOOKING');
        const nextCount = row.labelRetryCount + 1;
        await tx.shipment.update({
          where: { id: row.id },
          data: {
            labelRetryCount: { increment: 1 },
            failureCode: reason,
            nextAttemptAt: new Date(Date.now() + delayMs),
            leaseToken: null,
            leaseUntil: null,
            version: { increment: 1 },
          },
        });
        if (nextCount >= 5)
          await tx.$executeRaw`SELECT public.orca_dispatch_open_label_exception(${row.id}::uuid, ${reason})`;
      },
    );
  }
  async due(limit = 25) {
    return this.db.withSystemJobContext(DISPATCH_JOB, 'shipment.read', (tx) =>
      tx.shipment.findMany({
        where: {
          active: true,
          packingRecordId: { not: null },
          nextAttemptAt: { lte: new Date() },
          OR: [
            { bookingState: { in: ['INTENT', 'REQUESTED', 'UNKNOWN'] } },
            {
              bookingState: 'CONFIRMED',
              labelUrl: null,
              labelRetryCount: { lt: 5 },
            },
            // Operator-requested waybill cancellation (UC-101); uncertain ones retry a bounded number of times.
            { bookingState: 'CANCEL_REQUESTED' },
            { bookingState: 'CANCEL_UNKNOWN', verifyCount: { lt: 5 } },
          ],
          AND: [
            { OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }] },
          ],
        },
        select: {
          id: true,
          tenantId: true,
          packingRecordId: true,
          returnOrderId: true,
          version: true,
          labelRetryCount: true,
        },
        orderBy: { nextAttemptAt: 'asc' },
        take: limit,
      }),
    );
  }
  async pendingEvents(limit = 25, scan?: DispatchEventScan) {
    return this.db.withSystemJobContext(DISPATCH_JOB, 'outbox.read', (tx) =>
      tx.outboxEvent.findMany({
        where: {
          ownerScope: 'TENANT',
          type: { in: ['package.packed', 'return.reverse_requested'] },
          status: 'PENDING',
          tenantId: { not: null },
          availableAt: { lte: new Date() },
          ...(scan ? { createdAt: { lte: scan.createdThrough } } : {}),
          ...(scan?.afterId ? { id: { not: scan.afterId } } : {}),
        },
        select: {
          id: true,
          tenantId: true,
          aggregateId: true,
          payload: true,
          type: true,
          attempts: true,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        // Compare the cursor at PostgreSQL timestamp precision. Exclude its ID
        // explicitly because the cursor row may already be published or deferred.
        ...(scan?.afterId ? { cursor: { id: scan.afterId } } : {}),
        take: limit,
      }),
    );
  }
  async markEnqueued(job: DispatchJobData, eventId: string) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        const shipment = await tx.shipment.findFirst({
          where: {
            tenantId: job.tenantId,
            ...(job.returnOrderId
              ? { returnOrderId: job.returnOrderId }
              : { packingRecordId: job.packageId, direction: 'OUTBOUND' }),
          },
          orderBy: { createdAt: 'desc' },
          select: { fulfillmentOrderId: true },
        });
        if (shipment && !job.returnOrderId) {
          await this.lock(tx, shipment.fulfillmentOrderId);
          const [latest] = await tx.shipment.findMany({
            where: {
              tenantId: job.tenantId,
              packingRecordId: job.packageId,
              direction: 'OUTBOUND',
            },
            orderBy: { createdAt: 'desc' },
            select: { active: true, failureCode: true },
            take: 1,
          });
          if (
            latest &&
            !latest.active &&
            [MANUAL_DISPATCH_REQUOTE, MANUAL_DISPATCH_REJECTED].includes(
              latest.failureCode ?? '',
            )
          )
            return;
        }
        return tx.outboxEvent.updateMany({
          where: {
            id: eventId,
            tenantId: job.tenantId,
            aggregateId: job.packageId,
            type: job.returnOrderId
              ? 'return.reverse_requested'
              : 'package.packed',
            ownerScope: 'TENANT',
          },
          data: { status: 'PUBLISHED', publishedAt: new Date() },
        });
      },
    );
  }
  async deferEvent(eventId: string, reason: string): Promise<void> {
    await this.db.withSystemJobContext(
      DISPATCH_JOB,
      'outbox.read',
      async (tx) => {
        await tx.$executeRaw`SELECT orca_dispatch_defer_event(${eventId}::uuid,${reason})`;
      },
    );
  }
  async preparationFailed(
    job: DispatchJobData,
    reason: string,
    terminalEventId?: string,
  ) {
    return this.db.withOrcaContext(
      { ...this.context(job), action: 'shipment.update' },
      async (tx) => {
        if (job.returnOrderId) {
          const source = await tx.returnOrder.findFirst({
            where: { id: job.returnOrderId, tenantId: job.tenantId },
          });
          if (!source) throw dispatchFailure('AUTHORIZED_RETURN_REQUIRED');
          const prior = await tx.operationalException.findFirst({
            where: {
              tenantId: job.tenantId,
              returnOrderId: source.id,
              reasonCode: reason,
              status: 'OPEN',
            },
          });
          if (!prior)
            await tx.operationalException.create({
              data: {
                id: randomUUID(),
                tenantId: job.tenantId,
                warehouseId: source.originWarehouseId,
                returnOrderId: source.id,
                aggregateType: 'return',
                aggregateId: source.id,
                reasonCode: reason,
                status: 'OPEN',
                correlationId: source.id,
                evidenceRefs: { returnOrderId: source.id },
              },
            });
          return;
        }
        const packing = await tx.packingRecord.findFirst({
          where: { id: job.packageId, tenantId: job.tenantId },
        });
        if (!packing) throw dispatchFailure('PACKED_EVIDENCE_REQUIRED');
        await this.lock(tx, packing.fulfillmentOrderId);
        const active = await tx.shipment.findFirst({
          where: {
            tenantId: job.tenantId,
            fulfillmentOrderId: packing.fulfillmentOrderId,
            active: true,
          },
        });
        if (active) return;
        const exists = await tx.operationalException.findFirst({
          where: {
            tenantId: job.tenantId,
            aggregateType: 'packing',
            aggregateId: job.packageId,
            reasonCode: reason,
            status: 'OPEN',
          },
        });
        if (!exists)
          await tx.operationalException.create({
            data: {
              tenantId: job.tenantId,
              warehouseId: packing.warehouseId,
              aggregateType: 'packing',
              aggregateId: job.packageId,
              reasonCode: reason,
              status: 'OPEN',
              correlationId: job.packageId,
              evidenceRefs: {},
            },
          });
        await tx.fulfillmentOrder.update({
          where: { id: packing.fulfillmentOrderId },
          data: { status: 'PACKED_AWAITING_LABEL', version: { increment: 1 } },
        });
        if (terminalEventId)
          await tx.outboxEvent.updateMany({
            where: {
              id: terminalEventId,
              tenantId: job.tenantId,
              aggregateId: job.packageId,
              type: 'package.packed',
              status: 'PENDING',
            },
            data: {
              status: 'FAILED',
              lastError: reason,
              attempts: { increment: 1 },
            },
          });
      },
    );
  }
  async list(
    context: OrcaDatabaseContext,
    query: { limit: number; cursor?: string; warehouseId?: string },
    options?: { readonly includeAmounts?: boolean },
  ) {
    const includeAmounts = options?.includeAmounts === true;
    return this.db.withOrcaActor(
      {
        ...context,
        action: 'shipment.read',
        ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
      },
      async (tx) => {
        const items = await tx.shipment.findMany({
          where: {
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
            ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
          },
          select: {
            id: true,
            tenantId: true,
            warehouseId: true,
            fulfillmentOrderId: true,
            packingRecordId: true,
            carrierId: true,
            serviceId: true,
            trackingNumber: true,
            direction: true,
            chargeableWeightG: true,
            bookingState: true,
            status: true,
            labelUrl: true,
            dispatchSnapshot: true,
            candidateIndex: true,
            version: true,
            failureCode: true,
            createdAt: true,
            tenant: { select: { name: true, slug: true } },
            orcaWarehouse: { select: { code: true, name: true } },
            fulfillmentOrder: {
              select: {
                sequenceNo: true,
                ...(includeAmounts ? { codAmount: true } : {}),
              },
            },
            ...(includeAmounts
              ? {
                  codAmountVnd: true,
                  carrierChargedFeeVnd: true,
                  sellerFreightSnapshotVnd: true,
                }
              : {}),
          },
          // Shipment ids are random UUIDs, so newest-first needs createdAt with id as tie-break.
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        return {
          items: items
            .slice(0, query.limit)
            .map((row) => this.toShipmentView(row, includeAmounts)),
          pagination: {
            limit: query.limit,
            hasNext: items.length > query.limit,
            nextCursor:
              items.length > query.limit
                ? (items[query.limit - 1]?.id ?? null)
                : null,
          },
        };
      },
    );
  }
  async breakerDirectory(context: OrcaDatabaseContext) {
    return this.db.withOrcaActor(
      { ...context, action: 'integration_health.read' },
      (tx) =>
        tx.$queryRaw<
          Array<{
            account_id: string;
            carrier_id: string;
            warehouse_id: string;
            environment: string;
            status: string;
          }>
        >`SELECT * FROM orca_dispatch_health_directory()`,
    );
  }
  async detail(
    context: OrcaDatabaseContext,
    id: string,
    options?: { readonly includeAmounts?: boolean },
  ) {
    const includeAmounts = options?.includeAmounts === true;
    return this.db.withOrcaActor(
      { ...context, action: 'shipment.read' },
      async (tx) => {
        const row = await tx.shipment.findFirst({
          where: {
            id,
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
          },
          select: {
            id: true,
            tenantId: true,
            warehouseId: true,
            fulfillmentOrderId: true,
            packingRecordId: true,
            carrierId: true,
            serviceId: true,
            trackingNumber: true,
            direction: true,
            chargeableWeightG: true,
            bookingState: true,
            status: true,
            labelUrl: true,
            dispatchSnapshot: true,
            candidateIndex: true,
            version: true,
            failureCode: true,
            createdAt: true,
            tenant: { select: { name: true, slug: true } },
            orcaWarehouse: { select: { code: true, name: true } },
            fulfillmentOrder: {
              select: {
                sequenceNo: true,
                ...(includeAmounts ? { codAmount: true } : {}),
              },
            },
            ...(includeAmounts
              ? {
                  codAmountVnd: true,
                  carrierChargedFeeVnd: true,
                  sellerFreightSnapshotVnd: true,
                }
              : {}),
          },
        });
        if (!row) throw dispatchFailure('SHIPMENT_NOT_FOUND');
        return {
          view: this.toShipmentView(row, includeAmounts),
          labelKey: row.labelUrl,
        };
      },
    );
  }
  private toShipmentView(
    row: {
      readonly id: string;
      readonly tenantId: string;
      readonly warehouseId: string | null;
      readonly fulfillmentOrderId: string;
      readonly packingRecordId: string | null;
      readonly carrierId: string;
      readonly serviceId: string;
      readonly trackingNumber: string | null;
      readonly direction?: 'OUTBOUND' | 'RETURN';
      readonly chargeableWeightG?: number | null;
      readonly bookingState: string;
      readonly status: string;
      readonly labelUrl: string | null;
      readonly dispatchSnapshot: unknown;
      readonly candidateIndex: number;
      readonly version: number;
      readonly failureCode: string | null;
      readonly createdAt: Date;
      readonly tenant?: { readonly name: string; readonly slug: string } | null;
      readonly orcaWarehouse?: {
        readonly code: string;
        readonly name: string;
      } | null;
      readonly fulfillmentOrder?: {
        readonly sequenceNo: number;
        readonly codAmount?: Prisma.Decimal | null;
      } | null;
      readonly codAmountVnd?: Prisma.Decimal | null;
      readonly carrierChargedFeeVnd?: Prisma.Decimal | null;
      readonly sellerFreightSnapshotVnd?: Prisma.Decimal | null;
    },
    includeAmounts: boolean,
  ) {
    const direction = row.direction ?? 'OUTBOUND';
    const codAmountVnd = includeAmounts
      ? (row.codAmountVnd?.toFixed(0) ??
        (direction === 'RETURN'
          ? '0'
          : (row.fulfillmentOrder?.codAmount?.toFixed(0) ?? null)))
      : null;
    const carrierFee = includeAmounts
      ? (row.carrierChargedFeeVnd?.toFixed(0) ?? null)
      : null;
    const sellerSnapshotFee = includeAmounts
      ? (row.sellerFreightSnapshotVnd?.toFixed(0) ?? null)
      : null;
    const shippingFeeVnd = carrierFee ?? sellerSnapshotFee;
    const shippingFeeSource: 'CARRIER_CHARGED' | 'ESTIMATED' | null =
      carrierFee !== null
        ? 'CARRIER_CHARGED'
        : sellerSnapshotFee !== null
          ? 'ESTIMATED'
          : null;
    return {
      id: row.id,
      tenantId: row.tenantId,
      tenantName: row.tenant?.name ?? null,
      tenantSlug: row.tenant?.slug ?? null,
      warehouseId: row.warehouseId,
      warehouseCode: row.orcaWarehouse?.code ?? null,
      warehouseName: row.orcaWarehouse?.name ?? null,
      fulfillmentOrderId: row.fulfillmentOrderId,
      parcelNo: row.fulfillmentOrder?.sequenceNo ?? null,
      packingRecordId: row.packingRecordId,
      carrierId: row.carrierId,
      serviceId: row.serviceId,
      trackingNumber: row.trackingNumber,
      direction,
      chargeableWeightG: row.chargeableWeightG ?? null,
      bookingState: row.bookingState,
      status: row.status,
      version: row.version,
      failureCode: row.failureCode,
      createdAt: row.createdAt,
      carrierCode: this.carrierCode(row.dispatchSnapshot, row.candidateIndex),
      labelAvailable: !!row.labelUrl,
      codAmountVnd,
      shippingFeeVnd,
      shippingFeeSource,
    };
  }
  private carrierCode(snapshot: unknown, index: number): string | null {
    if (
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      !('candidates' in snapshot) ||
      !Array.isArray(snapshot.candidates)
    )
      return null;
    const candidate: unknown = snapshot.candidates[index];
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      !('carrierCode' in candidate) ||
      typeof candidate.carrierCode !== 'string' ||
      !/^[A-Z_]{1,30}$/.test(candidate.carrierCode)
    )
      return null;
    return candidate.carrierCode;
  }
}
