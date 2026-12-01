import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DeploymentEnvironment } from '@prisma/client';
import {
  DispatchCarrierDirectory,
  configuredCarrierEnvironment,
} from '@orca/catalog';
import type { OrcaSystemRlsContext } from '@orca/db';
import {
  ApplicationError,
  RealtimeEventBusPort,
  ShipmentLabelStorage,
  shipmentLabelFormat,
  shipmentLabelKey,
} from '@orca/shared';
import {
  CarrierBookingClient,
  type CarrierParty,
  type PackedCarrierParcel,
} from '../ports/carrier-booking.client';
import { RedisCarrierBreaker } from '../adapters/redis-carrier-breaker';
import {
  DispatchRepository,
  type DispatchJobData,
  type DispatchLease,
} from '../repositories/dispatch.repository';
import {
  dispatchFailure,
  retryDelayMs,
  verificationDelayMs,
} from '../domain/dispatch-state';
import {
  parseDispatchSnapshot,
  type DispatchSnapshot,
} from '../domain/dispatch-snapshot';
import {
  AUTO_COD_CANDIDATE_REJECTED,
  AUTO_COD_QUOTE_LIFETIME_MS,
  canBookAutoCodParcel,
  AUTO_COD_REPRICE_REQUIRED,
  stableAutoCodQuote,
} from '../domain/auto-cod-quote';
import { prioritizeOriginalAccount } from '../domain/return-candidate-order';
import {
  FreightMarkupReader,
  freightSaleVnd,
} from '../seller-freight/runtime/freight-markup.reader';
import {
  PACKED_REVIEW_LIFETIME_MS,
  type PackedReviewOffer,
} from '../domain/packed-seller-dispatch-review';
import {
  CarrierPricingService,
  type CarrierPricingRequest,
} from './carrier-pricing.service';

type PackedDispatch = Awaited<ReturnType<DispatchRepository['loadPacked']>>;

@Injectable()
export class DispatchService {
  constructor(
    private readonly repository: DispatchRepository,
    private readonly config: ConfigService,
    private readonly directory: DispatchCarrierDirectory,
    private readonly pricing: CarrierPricingService,
    private readonly breaker: RedisCarrierBreaker,
    private readonly client: CarrierBookingClient,
    private readonly labels: ShipmentLabelStorage,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
    @Optional()
    @Inject(FreightMarkupReader)
    private readonly markup?: Pick<FreightMarkupReader, 'forDispatch'>,
  ) {}
  private environment(): DeploymentEnvironment {
    try {
      return configuredCarrierEnvironment(
        this.config.get<string>('CARRIER_ENVIRONMENT'),
      );
    } catch {
      throw dispatchFailure('INVALID_ENVIRONMENT');
    }
  }
  /**
   * Freezes the price of a packed parcel or an authorized return from the carriers' API quotes; the
   * booking step then works through the ranked candidates, so a failing carrier is replaced.
   */
  async prepare(job: DispatchJobData) {
    const existing = await this.repository.existing(job);
    if (existing) return existing;
    const packed = await this.repository.loadPacked(job);
    const rejected =
      packed.packing.orcaFulfillmentOrder.parentOrder.dispatchMode ===
      'SELLER_REVIEW'
        ? await this.repository.rejectedAutoCandidates(job)
        : undefined;
    const { snapshot, evidence } = await this.pricePacked(
      job,
      packed,
      rejected,
    );
    return this.repository.createIntent(job, snapshot, evidence);
  }

  private async pricePacked(
    job: DispatchJobData,
    {
      packing,
      contract,
      declaredValueVnd,
      codVnd,
      returnCase,
      isAutoCod,
    }: PackedDispatch,
    excluded = new Set<string>(),
  ) {
    const context = this.repository.context(job);
    const environment = this.environment();
    const fulfillment = packing.orcaFulfillmentOrder;
    const order = fulfillment.parentOrder;
    const requiresMarkup =
      !returnCase && order.kind === 'SALES' && order.dispatchMode != null;
    const policy = requiresMarkup
      ? await this.markup?.forDispatch(job.packageId, job.tenantId)
      : null;
    if (requiresMarkup && !policy)
      throw dispatchFailure('FREIGHT_MARKUP_UNAVAILABLE');
    const markupVnd = policy?.markupVnd ?? '0';
    const manual = !returnCase && order.dispatchMode === 'SELLER_REVIEW';
    const terms = manual ? await this.repository.packedReviewTerms(job) : null;
    if (manual && !terms) throw dispatchFailure('SELLER_REVIEW_REQUIRED');
    const accepted = terms?.approved ?? terms?.estimated;
    const warehouseWard = packing.orcaWarehouse.wardCode;
    const pickup = returnCase
      ? (returnCase.pickupAddress as Record<string, unknown>)
      : null;
    if (
      !warehouseWard ||
      (pickup &&
        (typeof pickup['wardCode'] !== 'string' ||
          typeof pickup['provinceCode'] !== 'string'))
    )
      throw dispatchFailure('ADDRESS_MAPPING_REQUIRED');
    const input: CarrierPricingRequest = {
      context,
      tenantId: job.tenantId,
      warehouseId: packing.warehouseId,
      environment,
      direction: returnCase ? 'RETURN' : 'OUTBOUND',
      // Returns are always priced by cost; the seller's tier applies to outbound delivery only.
      tier:
        terms?.deliveryTier ??
        (returnCase
          ? 'ECONOMY'
          : order.deliveryTier === 'EXPRESS' ||
              order.deliveryTier === 'BALANCED'
            ? order.deliveryTier
            : 'ECONOMY'),
      originWardCode: pickup ? String(pickup['wardCode']) : warehouseWard,
      destinationWardCode: pickup ? warehouseWard : order.toWardCode,
      destinationProvinceCode: pickup
        ? String(pickup['provinceCode'])
        : order.toProvinceCode,
      weightG: packing.actualWeightG,
      lengthCm: Number(packing.actualLengthCm.toFixed(2)),
      widthCm: Number(packing.actualWidthCm.toFixed(2)),
      heightCm: Number(packing.actualHeightCm.toFixed(2)),
      itemCount: fulfillment.items.reduce((sum, item) => sum + item.qty, 0),
      declaredValueVnd,
      codVnd,
    };
    const quoteAuto = async (request: CarrierPricingRequest) =>
      isAutoCod
        ? await stableAutoCodQuote(
            codVnd,
            declaredValueVnd,
            excluded,
            async (finalCod) => {
              try {
                const priced = await this.pricing.price({
                  ...request,
                  codVnd: finalCod,
                });
                return {
                  ...priced,
                  candidates: priced.candidates.filter((candidate) =>
                    canBookAutoCodParcel(candidate, request),
                  ),
                };
              } catch (error) {
                if (
                  error instanceof ApplicationError &&
                  error.code === 'DISPATCH.NO_API_QUOTE'
                )
                  throw dispatchFailure('AUTO_COD_NO_ELIGIBLE_QUOTE');
                if (
                  error instanceof ApplicationError &&
                  error.code === 'DISPATCH.QUOTE_UNAVAILABLE'
                )
                  throw new ApplicationError({
                    category: 'DEPENDENCY_UNAVAILABLE',
                    code: 'DISPATCH.AUTO_COD_QUOTE_UNAVAILABLE',
                    message:
                      'Carrier quotes are temporarily unavailable for this parcel.',
                    retryable: true,
                    cause: error,
                  });
                throw error;
              }
            },
            markupVnd,
          )
        : null;
    const price = async (request: CarrierPricingRequest) => {
      const auto = await quoteAuto(request);
      const priced = auto?.priced ?? (await this.pricing.price(request));
      return {
        auto,
        priced: {
          ...priced,
          candidates: priced.candidates.filter(
            (candidate) =>
              !excluded.has(`${candidate.accountId}:${candidate.serviceId}`),
          ),
        },
      };
    };
    let pricedTerms: Awaited<ReturnType<typeof price>> | null;
    const quoteUnavailable = (error: unknown) =>
      error instanceof ApplicationError &&
      ['DISPATCH.NO_API_QUOTE', 'DISPATCH.AUTO_COD_NO_ELIGIBLE_QUOTE'].includes(
        error.code,
      );
    try {
      pricedTerms = await price({ ...input, serviceId: accepted?.serviceId });
    } catch (error) {
      if (!accepted || !quoteUnavailable(error)) throw error;
      pricedTerms = null;
    }
    if (accepted && policy) {
      const exact = pricedTerms?.priced.candidates.find(
        (candidate) =>
          candidate.carrierId === accepted.carrierId &&
          candidate.serviceId === accepted.serviceId,
      );
      if (
        !exact ||
        freightSaleVnd(exact.purchaseVnd, markupVnd) !== accepted.amountVnd
      ) {
        const reason = exact ? 'PRICE_CHANGED' : 'SERVICE_UNAVAILABLE';
        const toOffer = (
          candidate: NonNullable<typeof exact>,
          finalCodVnd: string,
        ): PackedReviewOffer => ({
          carrierId: candidate.carrierId,
          serviceId: candidate.serviceId,
          optionRef: randomUUID(),
          carrierName: candidate.carrierCode,
          serviceName: candidate.serviceName ?? candidate.serviceCode,
          amountVnd: freightSaleVnd(candidate.purchaseVnd, markupVnd),
          codVnd: finalCodVnd,
          markupVersion: policy.version,
        });
        const offers: PackedReviewOffer[] = [];
        if (exact) {
          offers.push(toOffer(exact, pricedTerms?.auto?.finalCodVnd ?? codVnd));
        } else {
          try {
            const alternatives = await this.pricing.price({
              ...input,
              ignoreRuleFilter: true,
            });
            for (const candidate of alternatives.candidates) {
              if (
                candidate.serviceId === accepted.serviceId ||
                excluded.has(`${candidate.accountId}:${candidate.serviceId}`)
              )
                continue;
              if (!isAutoCod) {
                offers.push(toOffer(candidate, codVnd));
                continue;
              }
              try {
                const replacement = await quoteAuto({
                  ...input,
                  serviceId: candidate.serviceId,
                });
                if (replacement)
                  offers.push(
                    toOffer(replacement.candidate, replacement.finalCodVnd),
                  );
              } catch (error) {
                if (!quoteUnavailable(error)) throw error;
              }
            }
          } catch (error) {
            if (!quoteUnavailable(error)) throw error;
          }
        }
        const staged = await this.repository.stagePackedReview(
          job,
          order.version,
          packing.version,
          reason,
          offers,
          new Date(Date.now() + PACKED_REVIEW_LIFETIME_MS),
        );
        if (staged && offers.length > 0) {
          void this.realtime
            ?.publishWakeup('outbox_realtime')
            .catch(() => undefined);
        }
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'DISPATCH.SELLER_REVIEW_REQUIRED',
          message: 'The packed parcel is waiting for Seller approval.',
          retryable: true,
        });
      }
    }
    if (!pricedTerms) throw dispatchFailure('NO_API_QUOTE');
    const { auto, priced } = pricedTerms;
    const candidates = auto
      ? [auto.candidate]
      : prioritizeOriginalAccount(
          priced.candidates,
          await this.repository.originalCarrierAccountId(job),
        );
    const first = candidates[0];
    if (!first) throw dispatchFailure('NO_API_QUOTE');
    const snapshot = parseDispatchSnapshot({
      version: auto ? 3 : 2,
      packingVersion: packing.version,
      contractId: contract.id,
      freightTariffId: contract.freightTariffVersionId,
      freightLineId: null,
      sellerFeeVnd: freightSaleVnd(first.purchaseVnd, markupVnd),
      ...(policy
        ? { freightMarkupVnd: markupVnd, freightMarkupVersion: policy.version }
        : {}),
      ...(manual
        ? {
            manualQuoteExpiresAt: new Date(
              Date.now() + AUTO_COD_QUOTE_LIFETIME_MS,
            ).toISOString(),
          }
        : {}),
      codVnd: auto?.finalCodVnd ?? codVnd,
      declaredValueVnd,
      environment,
      candidates,
      ruleId: priced.ruleId,
      ruleVersion: priced.ruleVersion,
      ...(auto
        ? {
            autoCodFreeze: {
              goodsDueVnd: codVnd,
              quotedFeeVnd: freightSaleVnd(first.purchaseVnd, markupVnd),
              finalCodVnd: auto.finalCodVnd,
              quotedAt: auto.quotedAt.toISOString(),
              expiresAt: new Date(
                auto.quotedAt.getTime() + AUTO_COD_QUOTE_LIFETIME_MS,
              ).toISOString(),
              orderVersion: order.version,
              packingVersion: packing.version,
              carrierAccountId: first.accountId,
              carrierId: first.carrierId,
              serviceId: first.serviceId,
            },
          }
        : {}),
    });
    const evidence = auto
      ? {
          carrierQuote: priced.evidence,
          packed: {
            weightG: input.weightG,
            lengthCm: input.lengthCm,
            widthCm: input.widthCm,
            heightCm: input.heightCm,
            itemCount: input.itemCount,
          },
          quotedCodVnd: auto.finalCodVnd,
        }
      : priced.evidence;
    return { snapshot, evidence };
  }

  private async refreshAutoIntentIfNeeded(
    job: DispatchJobData,
    lease: DispatchLease,
    snapshot: Extract<DispatchSnapshot, { version: 3 }>,
    packed: PackedDispatch,
  ): Promise<boolean> {
    const { shipment } = lease;
    const freeze = snapshot.autoCodFreeze;
    const changed =
      !packed.isAutoCod ||
      freeze.goodsDueVnd !== packed.codVnd ||
      freeze.packingVersion !== packed.packing.version ||
      freeze.orderVersion !==
        packed.packing.orcaFulfillmentOrder.parentOrder.version ||
      packed.declaredValueVnd !== snapshot.declaredValueVnd;
    const expired = Date.parse(freeze.expiresAt) <= Date.now();
    const reprice = [
      AUTO_COD_REPRICE_REQUIRED,
      AUTO_COD_CANDIDATE_REJECTED,
    ].some((reason) => reason === shipment.failureCode);
    if (!changed && !expired && !reprice) return false;
    if (
      !changed &&
      !reprice &&
      shipment.autoCodHeldAt &&
      !shipment.autoCodApprovedAt &&
      !(await this.repository.canRefreshAutoHold(job, lease))
    )
      return true;
    if (
      packed.packing.orcaFulfillmentOrder.parentOrder.dispatchMode ===
        'SELLER_REVIEW' &&
      (await this.repository.refreshManualDispatch(job, lease))
    )
      return true;
    try {
      if (!packed.isAutoCod) throw dispatchFailure('PACKED_MONEY_CHANGED');
      const excluded = await this.repository.rejectedAutoCandidates(job);
      const refreshed = await this.pricePacked(job, packed, excluded);
      if (refreshed.snapshot.version !== 3)
        throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
      await this.repository.replaceAutoIntent(
        job,
        lease,
        refreshed.snapshot,
        refreshed.evidence,
      );
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.category === 'UNEXPECTED'
      )
        throw error;
      await this.repository.deferAutoReprice(job, lease, error.code);
    }
    return true;
  }
  /** The object extension follows the carrier's actual label format (PDF, or GHN's HTML page). */
  private labelKey(
    tenantId: string,
    shipmentId: string,
    label: Uint8Array,
  ): string {
    const format = shipmentLabelFormat(label);
    if (!format) throw dispatchFailure('LABEL_NOT_PDF');
    return shipmentLabelKey(tenantId, shipmentId, format);
  }
  private async party(
    context: OrcaSystemRlsContext,
    name: string | null,
    phone: string | null,
    address: string,
    province: string,
    ward: string,
    district: string | null,
  ): Promise<CarrierParty> {
    if (!name || !phone) throw dispatchFailure('ADDRESS_MAPPING_REQUIRED');
    return {
      name,
      phone,
      address,
      ...(await this.directory.address(context, province, ward, district)),
    };
  }
  /**
   * Cancels a confirmed carrier booking (SS-1315). Only a positive carrier confirmation reaches
   * CANCELLED; an uncertain result keeps the booking active as CANCEL_UNKNOWN and reverses nothing.
   */
  async cancel(
    job: DispatchJobData,
  ): Promise<'CANCELLED' | 'UNKNOWN' | 'REFUSED' | 'SKIPPED'> {
    const claimed = await this.repository.claimCancel(job);
    if (!claimed) return 'SKIPPED';
    const { lease, attemptId } = claimed;
    // A concurrent return arrival after the operator request must win over the cancellation:
    // never call the carrier/void freight once the warehouse has physically received the parcel.
    if (!(await this.repository.cancelStillEligible(lease))) return 'SKIPPED';
    const row = lease.shipment,
      candidate = lease.snapshot.candidates[row.candidateIndex];
    if (
      !candidate ||
      !row.warehouseId ||
      !row.bookingRef ||
      !row.trackingNumber
    )
      throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
    try {
      const account = await this.directory.resolve(
        this.repository.context(job),
        candidate.accountId,
        row.warehouseId,
        lease.snapshot.environment,
      );
      await this.client.cancel(account, row.trackingNumber, row.bookingRef);
    } catch (error) {
      const code = error instanceof ApplicationError ? error.code : undefined;
      if (code === 'DISPATCH.CANCELLATION_HANDOVER_STARTED') {
        await this.repository.cancelRefused(job, lease, attemptId, code);
        return 'REFUSED';
      }
      await this.repository.cancelUnknown(
        job,
        lease,
        attemptId,
        code ?? 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
        30000,
      );
      return 'UNKNOWN';
    }
    await this.repository.cancelConfirmed(job, lease, attemptId);
    return 'CANCELLED';
  }

  async track(job: DispatchJobData) {
    const row = await this.repository.existing(job);
    if (
      !row?.trackingNumber ||
      !row.carrierAccountId ||
      !row.warehouseId ||
      row.direction !== 'RETURN' ||
      row.bookingState !== 'CONFIRMED'
    )
      throw dispatchFailure('CONFIRMED_REVERSE_REQUIRED');
    const snapshot = parseDispatchSnapshot(row.dispatchSnapshot);
    const account = await this.directory.resolve(
      this.repository.context(job),
      row.carrierAccountId,
      row.warehouseId,
      snapshot.environment,
    );
    const update = await this.client.track(account, row.trackingNumber);
    if (update.trackingNumber !== row.trackingNumber)
      throw dispatchFailure('TRACKING_IDENTITY_MISMATCH');
    return { shipmentId: row.id, ...update };
  }
  async process(job: DispatchJobData): Promise<void> {
    if (await this.repository.hasCancelIntent(job)) {
      await this.cancel(job);
      return;
    }
    await this.prepare(job);
    const lease = await this.repository.claim(job);
    if (!lease) return;
    const row = lease.shipment,
      candidate = lease.snapshot.candidates[row.candidateIndex];
    if (!candidate || !row.warehouseId || !row.bookingRef)
      throw dispatchFailure('INVALID_DISPATCH_SNAPSHOT');
    let attemptId: string | undefined;
    let confirmedFeeVnd: string | undefined;
    let requested = false;
    let confirmed = row.bookingState === 'CONFIRMED';
    try {
      const loadedAuto =
        lease.snapshot.version === 3 && row.bookingState === 'INTENT'
          ? await this.repository.loadPacked(job)
          : null;
      if (
        loadedAuto &&
        lease.snapshot.version === 3 &&
        (await this.refreshAutoIntentIfNeeded(
          job,
          lease,
          lease.snapshot,
          loadedAuto,
        ))
      )
        return;
      if (
        row.bookingState === 'INTENT' &&
        lease.snapshot.manualQuoteExpiresAt &&
        Date.parse(lease.snapshot.manualQuoteExpiresAt) <= Date.now() &&
        (await this.repository.refreshManualDispatch(job, lease))
      )
        return;
      const account = await this.directory.resolve(
        this.repository.context(job),
        candidate.accountId,
        row.warehouseId,
        lease.snapshot.environment,
      );
      if (lease.recover) {
        const result = await this.client.resolve(account, row.bookingRef);
        if (result.kind === 'UNRESOLVED') {
          await this.repository.defer(
            job,
            lease,
            result.reason,
            true,
            verificationDelayMs(
              (row.verifyCount ?? 0) + 1,
              undefined,
              Math.random(),
            ),
          );
          return;
        }
        if (result.kind === 'ABSENT') {
          await this.repository.absent(job, lease, result.evidenceCode);
          return;
        }
        await this.repository.confirm(
          job,
          lease,
          result.trackingNumber,
          undefined,
          result.chargedFeeVnd,
        );
        confirmed = true;
        await this.saveConfirmedLabel(
          job,
          lease,
          account,
          result.trackingNumber,
        );
        return;
      }
      let tracking = row.trackingNumber;
      if (!confirmed) {
        const permit = await this.breaker.acquire(
          candidate.accountId,
          lease.snapshot.environment,
        );
        if (!permit.allowed) {
          await this.repository.failure(
            job,
            lease,
            'DISPATCH.CIRCUIT_OPEN',
            lease.snapshot.manualQuoteExpiresAt ? 30_000 : null,
          );
          return;
        }
        const { packing, codVnd, declaredValueVnd, returnCase } =
          loadedAuto ?? (await this.repository.loadPacked(job));
        if (packing.version !== lease.snapshot.packingVersion)
          throw dispatchFailure('PACKING_CHANGED');
        if (
          codVnd !==
            (lease.snapshot.autoCodFreeze?.goodsDueVnd ??
              lease.snapshot.codVnd) ||
          declaredValueVnd !== lease.snapshot.declaredValueVnd
        )
          throw dispatchFailure('PACKED_MONEY_CHANGED');
        const order = packing.orcaFulfillmentOrder.parentOrder,
          warehouse = packing.orcaWarehouse;
        let sender: CarrierParty;
        if (returnCase) {
          const pickup = returnCase.pickupAddress as Record<string, unknown>;
          sender = await this.party(
            this.repository.context(job),
            String(pickup['name']),
            String(pickup['phone']),
            String(pickup['address']),
            String(pickup['provinceCode']),
            String(pickup['wardCode']),
            null,
          );
        } else if (account.carrier !== 'GHTK') {
          sender = await this.party(
            this.repository.context(job),
            warehouse.contactName,
            warehouse.contactPhone,
            warehouse.address,
            warehouse.provinceCode,
            warehouse.wardCode,
            warehouse.districtCode,
          );
        } else {
          const mapping = account.pickupMapping;
          const required = [
            'pick_name',
            'pick_tel',
            'pick_address',
            'pick_province',
            'pick_ward',
          ];
          if (
            !mapping['pick_address_id'] &&
            required.some((k) => typeof mapping[k] !== 'string' || !mapping[k])
          )
            throw dispatchFailure('ADDRESS_MAPPING_REQUIRED');
          const pickupAddressId =
            typeof mapping['pick_address_id'] === 'string'
              ? mapping['pick_address_id']
              : undefined;
          if (
            pickupAddressId &&
            required.some((k) => typeof mapping[k] !== 'string' || !mapping[k])
          ) {
            // GHTK still requires the full pickup details next to pick_address_id; derive them from the warehouse.
            sender = {
              ...(await this.party(
                this.repository.context(job),
                warehouse.contactName,
                warehouse.contactPhone,
                warehouse.address,
                warehouse.provinceCode,
                warehouse.wardCode,
                warehouse.districtCode,
              )),
              pickupAddressId,
            };
          } else {
            sender = {
              pickupAddressId,
              name: String(mapping['pick_name'] ?? ''),
              phone: String(mapping['pick_tel'] ?? ''),
              address: String(mapping['pick_address'] ?? ''),
              province: String(mapping['pick_province'] ?? ''),
              ward: String(mapping['pick_ward'] ?? ''),
              district:
                typeof mapping['pick_district'] === 'string'
                  ? mapping['pick_district']
                  : undefined,
              newAddress: !mapping['pick_district'],
            };
          }
        }
        const parcel: PackedCarrierParcel = {
          reference: row.bookingRef,
          status: returnCase ? 'AUTHORIZED_RETURN' : 'PACKED',
          ...(returnCase ? { returnOrderId: returnCase.id } : {}),
          contentsVerified: !returnCase,
          weightG: packing.actualWeightG,
          lengthCm: Number(packing.actualLengthCm.toFixed(2)),
          widthCm: Number(packing.actualWidthCm.toFixed(2)),
          heightCm: Number(packing.actualHeightCm.toFixed(2)),
          codVnd: lease.snapshot.codVnd,
          declaredValueVnd,
          content: 'ORCA parcel',
          ...(order.deliveryNote ? { deliveryNote: order.deliveryNote } : {}),
          serviceCode: candidate.serviceCode,
          sender,
          recipient: await this.party(
            this.repository.context(job),
            returnCase ? warehouse.contactName : order.recipientName,
            returnCase ? warehouse.contactPhone : order.recipientPhone,
            returnCase ? warehouse.address : order.recipientAddress,
            returnCase ? warehouse.provinceCode : order.toProvinceCode,
            returnCase ? warehouse.wardCode : order.toWardCode,
            returnCase ? warehouse.districtCode : order.toDistrictCode,
          ),
        };
        const attempt = await this.repository.requested(
          job,
          lease,
          createHash('sha256').update(JSON.stringify(parcel)).digest('hex'),
        );
        if (!attempt) return;
        attemptId = attempt;
        requested = true;
        try {
          const waybill = await this.client.create(account, parcel);
          tracking = waybill.trackingNumber;
          confirmedFeeVnd = waybill.chargedFeeVnd;
        } catch (error) {
          if (
            error instanceof ApplicationError &&
            [
              'DISPATCH.CARRIER_OUTCOME_UNCERTAIN',
              'DISPATCH.CARRIER_REFERENCE_EXISTS',
            ].includes(error.code)
          ) {
            await this.repository.defer(
              job,
              lease,
              error.code,
              true,
              verificationDelayMs(
                row.verifyCount ?? 0,
                error.code,
                Math.random(),
              ),
              attemptId,
            );
            try {
              await this.breaker.report(
                candidate.accountId,
                lease.snapshot.environment,
                permit,
                false,
              );
            } catch {
              /* Durable UNKNOWN remains held on Redis loss. */
            }
            return;
          }
          if (error instanceof ApplicationError) {
            const transient =
              error.category === 'DEPENDENCY_UNAVAILABLE' ||
              error.category === 'RATE_LIMIT';
            if (transient) {
              try {
                await this.breaker.report(
                  candidate.accountId,
                  lease.snapshot.environment,
                  permit,
                  false,
                );
              } catch {
                /* PG recovery does not depend on telemetry. */
              }
            }
            await this.repository.failure(
              job,
              lease,
              error.code,
              transient && row.retryCount < 3
                ? retryDelayMs(row.retryCount, Math.random())
                : null,
              attemptId,
            );
            return;
          }
          throw error;
        }
        await this.repository.confirm(
          job,
          lease,
          tracking,
          attemptId,
          confirmedFeeVnd,
        );
        confirmed = true;
        requested = false;
        try {
          await this.breaker.report(
            candidate.accountId,
            lease.snapshot.environment,
            permit,
            true,
          );
        } catch {
          /* Keep confirmed booking while telemetry recovers. */
        }
      }
      if (!tracking) throw dispatchFailure('INVALID_TRACKING');
      await this.saveConfirmedLabel(job, lease, account, tracking);
      return;
    } catch (error) {
      const candidateReason =
        error instanceof ApplicationError
          ? error.code
          : 'DISPATCH.DEPENDENCY_FAILURE';
      const reason = /^[A-Z0-9_.-]{1,100}$/.test(candidateReason)
        ? candidateReason
        : 'DISPATCH.DEPENDENCY_FAILURE';
      if (
        !confirmed &&
        !requested &&
        !lease.recover &&
        error instanceof ApplicationError &&
        error.category === 'BUSINESS_RULE' &&
        reason !== 'DISPATCH.BREAKER_UNAVAILABLE'
      ) {
        await this.repository.failure(job, lease, reason, null);
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `label-failed:${lease.shipment.id}:${reason}`,
            topic: 'shipment.label_failed',
            tenantId: lease.shipment.tenantId,
            warehouseId: lease.shipment.warehouseId,
            payload: {
              shipmentId: lease.shipment.id,
              reason,
            },
          })
          .catch(() => undefined);
        return;
      }
      await this.repository.defer(
        job,
        lease,
        reason,
        !confirmed && (requested || lease.recover),
        30000,
        attemptId,
      );
    }
  }

  private async saveConfirmedLabel(
    job: DispatchJobData,
    lease: DispatchLease,
    account: Awaited<ReturnType<DispatchCarrierDirectory['resolve']>>,
    trackingNumber: string,
  ) {
    const row = lease.shipment;
    try {
      const label = await this.client.label(account, trackingNumber);
      const key = this.labelKey(row.tenantId, row.id, label);
      await this.labels.put(key, label);
      await this.repository.labelSaved(job, lease, key);
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `label-ready:${row.id}`,
          topic: 'shipment.label_ready',
          tenantId: row.tenantId,
          warehouseId: row.warehouseId,
          payload: {
            shipmentId: row.id,
            trackingNumber,
            labelKey: key,
          },
        })
        .catch(() => undefined);
    } catch (error) {
      const reason =
        error instanceof ApplicationError
          ? error.code
          : 'DISPATCH.DEPENDENCY_FAILURE';
      const delayMs = Math.min(
        30000,
        2000 * 2 ** Math.min(row.labelRetryCount, 4),
      );
      await this.repository.deferLabel(job, lease, reason, delayMs);
    }
  }
}
