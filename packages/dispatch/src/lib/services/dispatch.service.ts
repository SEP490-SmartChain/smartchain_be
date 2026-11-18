import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, DeploymentEnvironment } from '@prisma/client';
import {
  DispatchCarrierDirectory,
  CarrierRateQuoteService,
  configuredCarrierEnvironment,
} from '@orca/catalog';
import { RatingService } from '@orca/rating';
import {
  DispatchRuleReader,
  RuleEngine,
  type RuleCondition,
} from '@orca/rules';
import type { OrcaSystemRlsContext } from '@orca/db';
import {
  ApplicationError,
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
import { dispatchFailure, retryDelayMs } from '../domain/dispatch-state';
import {
  parseDispatchSnapshot,
  type DispatchCandidate,
} from '../domain/dispatch-snapshot';

function hasDeliveryTier(condition: RuleCondition): boolean {
  return condition.kind === 'PREDICATE'
    ? condition.field === 'deliveryTier'
    : condition.conditions.some(hasDeliveryTier);
}

@Injectable()
export class DispatchService {
  constructor(
    private readonly repository: DispatchRepository,
    private readonly config: ConfigService,
    private readonly rating: RatingService,
    private readonly directory: DispatchCarrierDirectory,
    private readonly carrierQuotes: CarrierRateQuoteService,
    private readonly rules: DispatchRuleReader,
    private readonly engine: RuleEngine,
    private readonly breaker: RedisCarrierBreaker,
    private readonly client: CarrierBookingClient,
    private readonly labels: ShipmentLabelStorage,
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
  private providerService(id: string, code: string, carrier: string): string {
    const vtp = (v: unknown): v is string =>
      carrier === 'VIETTEL_POST' &&
      typeof v === 'string' &&
      /^[A-Za-z0-9_-]{1,20}$/.test(v);
    // Catalogue stores service codes uppercase (upperTrim DTO); GHTK `transport` is lowercase.
    const known = (v: string) =>
      ['2', '5', 'road', 'fly'].includes(v.toLowerCase());
    if (known(code)) return code.toLowerCase();
    if (vtp(code)) return code;
    let mappings: unknown;
    try {
      mappings = JSON.parse(
        this.config.get<string>('DISPATCH_SERVICE_MAPPING_JSON') ?? '{}',
      );
    } catch {
      throw dispatchFailure('SERVICE_MAPPING_REQUIRED');
    }
    const value =
      mappings && typeof mappings === 'object' && !Array.isArray(mappings)
        ? (mappings as Record<string, unknown>)[id]
        : undefined;
    if (typeof value === 'string' && known(value)) return value.toLowerCase();
    if (!vtp(value)) throw dispatchFailure('SERVICE_MAPPING_REQUIRED');
    return value;
  }
  async prepare(job: DispatchJobData) {
    const existing = await this.repository.existing(job);
    if (existing) return existing;
    const { packing, contract, declaredValueVnd, codVnd, returnCase } =
      await this.repository.loadPacked(job);
    if (!returnCase)
      return this.prepareApiQuote(
        job,
        packing,
        contract,
        declaredValueVnd,
        codVnd,
      );
    const fulfillment = packing.orcaFulfillmentOrder,
      order = fulfillment.parentOrder;
    const context = this.repository.context(job),
      environment = this.environment();
    const quoted = await this.rating.finalQuote(context, {
      sellerTariffId: contract.freightTariffVersionId,
      // System quotes use each carrier's ORCA-level monthly agreement setting.
      volumeCount: 0,
      parcels: [
        {
          packageId: job.packageId,
          warehouseId: packing.warehouseId,
          destinationProvince: returnCase
            ? String(
                (returnCase.pickupAddress as Record<string, unknown>)[
                  'provinceCode'
                ],
              )
            : order.toProvinceCode,
          weightGram: packing.actualWeightG,
          lengthCm: packing.actualLengthCm.toFixed(2),
          widthCm: packing.actualWidthCm.toFixed(2),
          heightCm: packing.actualHeightCm.toFixed(2),
          direction: returnCase ? 'RETURN' : 'OUTBOUND',
          declaredValueVnd,
        },
      ],
    });
    const quote = quoted.parcels[0];
    if (!quote || !('seller' in quote) || !quote.complete)
      throw dispatchFailure('NO_EFFECTIVE_FREIGHT');
    const accounts = await this.directory.accounts(
      context,
      packing.warehouseId,
      environment,
    );
    const ruleSnapshots = await this.rules.effective(
      context,
      packing.warehouseId,
    );
    const result = this.engine.evaluate('CARRIER', {
      rules: ruleSnapshots,
      tenantId: job.tenantId,
      provinceCode: returnCase
        ? String(
            (returnCase.pickupAddress as Record<string, unknown>)[
              'provinceCode'
            ],
          )
        : order.toProvinceCode,
      wardCode: order.toWardCode,
      warehouseId: packing.warehouseId,
      weightG: packing.actualWeightG,
      itemCount: fulfillment.items.reduce((sum, item) => sum + item.qty, 0),
      codAmountVnd: codVnd,
      isCod: codVnd !== '0',
      deliveryTier: order.deliveryTier,
    });
    const first =
      result?.action['carrierServiceId'] ??
      this.config.get<string>('DISPATCH_DEFAULT_SERVICE_ID');
    const fallback =
      result?.action['fallbackServiceIds'] ??
      this.config.get<string>('DISPATCH_FALLBACK_SERVICE_IDS_JSON', '[]');
    let rest: unknown = fallback;
    if (typeof rest === 'string') {
      try {
        rest = JSON.parse(rest);
      } catch {
        throw dispatchFailure('INVALID_FALLBACK_CONFIGURATION');
      }
    }
    if (
      typeof first !== 'string' ||
      !Array.isArray(rest) ||
      rest.some((v) => typeof v !== 'string') ||
      rest.length > 19
    )
      throw dispatchFailure('DEFAULT_CARRIER_REQUIRED');
    const services = await this.directory.services(context);
    const selected: DispatchCandidate[] = [];
    const seenCarriers = new Set<string>();
    for (const serviceId of [first, ...rest] as string[]) {
      const candidate = quote.candidates.find(
        (c) => c.serviceId === serviceId && c.eligible && c.purchase,
      );
      const service = services.find((s) => s.id === serviceId);
      const account = accounts.find(
        (a) => a.carrierId === candidate?.carrierId,
      );
      if (
        !candidate?.purchase ||
        !candidate.rateCardId ||
        !candidate.version ||
        !service ||
        !account ||
        seenCarriers.has(account.carrierId)
      )
        continue;
      if (!['GHN', 'GHTK', 'VIETTEL_POST'].includes(account.orcaCarrier.code))
        continue;
      selected.push({
        accountId: account.id,
        carrierId: account.carrierId,
        carrierCode: account.orcaCarrier.code,
        serviceId: service.id,
        serviceCode: this.providerService(
          service.id,
          service.code,
          account.orcaCarrier.code,
        ),
        purchaseVnd: candidate.purchase.totalVnd,
        rateCardId: candidate.rateCardId,
        rateCardVersion: candidate.version,
        chargeableWeightG: candidate.purchase.roundedWeightGram,
      });
      seenCarriers.add(account.carrierId);
    }
    if (!selected.length) throw dispatchFailure('NO_ELIGIBLE_CARRIER');
    const snapshot = parseDispatchSnapshot({
      version: 1,
      packingVersion: packing.version,
      contractId: contract.id,
      freightTariffId: quote.sellerTariffId,
      freightLineId: quote.sellerLineId,
      sellerFeeVnd: quote.seller.totalVnd,
      codVnd,
      declaredValueVnd,
      environment,
      candidates: selected,
      ruleId: result?.ruleId ?? null,
      ruleVersion: result?.ruleVersion ?? null,
    });
    return this.repository.createIntent(job, snapshot, {
      ...quoted,
      volumeEvidence: {
        source: 'PLATFORM_CARRIER_CONFIGURATION',
        carriers: quote.candidates.map((candidate) => ({
          carrierId: candidate.carrierId,
          serviceId: candidate.serviceId,
          monthlyVolumeCount: candidate.purchaseVolumeCount,
        })),
      },
      tariffRevision: quote.sellerTariffRevision ?? null,
    } as unknown as Prisma.InputJsonValue);
  }
  private async prepareApiQuote(
    job: DispatchJobData,
    packing: Awaited<ReturnType<DispatchRepository['loadPacked']>>['packing'],
    contract: Awaited<ReturnType<DispatchRepository['loadPacked']>>['contract'],
    declaredValueVnd: string,
    codVnd: string,
  ) {
    const context = this.repository.context(job);
    const environment = this.environment();
    const warehouse = packing.orcaWarehouse;
    const fulfillment = packing.orcaFulfillmentOrder;
    const order = fulfillment.parentOrder;
    const [accounts, services, snapshots] = await Promise.all([
      this.directory.accounts(context, packing.warehouseId, environment),
      this.directory.services(context),
      this.rules.effective(context, packing.warehouseId),
    ]);
    const tierRules = snapshots.filter((snapshot) =>
      hasDeliveryTier(snapshot.condition),
    );
    const rule = this.engine.evaluate('CARRIER', {
      rules: tierRules,
      tenantId: job.tenantId,
      provinceCode: order.toProvinceCode,
      wardCode: order.toWardCode,
      warehouseId: packing.warehouseId,
      weightG: packing.actualWeightG,
      itemCount: fulfillment.items.reduce((sum, item) => sum + item.qty, 0),
      codAmountVnd: codVnd,
      isCod: codVnd !== '0',
      deliveryTier: order.deliveryTier,
    });
    const chosen = rule?.action['carrierServiceId'];
    const fallbacks = rule?.action['fallbackServiceIds'];
    const serviceIds =
      typeof chosen === 'string' && Array.isArray(fallbacks)
        ? [
            chosen,
            ...fallbacks.filter((v): v is string => typeof v === 'string'),
          ]
        : services.map((service) => service.id);
    const targets = [...new Set(serviceIds)].flatMap((serviceId) => {
      const service = services.find((item) => item.id === serviceId);
      const account = accounts.find(
        (item) => item.carrierId === service?.carrierId,
      );
      if (
        !service ||
        !account ||
        !['GHN', 'GHTK'].includes(account.orcaCarrier.code)
      )
        return [];
      try {
        return [
          {
            service,
            account,
            serviceCode: this.providerService(
              service.id,
              service.code,
              account.orcaCarrier.code,
            ),
          },
        ];
      } catch {
        return [];
      }
    });
    const results = await Promise.allSettled(
      targets.map(async (target) => {
        const quote = await this.carrierQuotes.quote(
          context,
          target.account.id,
          {
            serviceId: target.service.id,
            originDivisionCode: warehouse.wardCode,
            destinationDivisionCode: order.toWardCode,
            weightG: packing.actualWeightG,
            lengthCm: Number(packing.actualLengthCm.toFixed(2)),
            widthCm: Number(packing.actualWidthCm.toFixed(2)),
            heightCm: Number(packing.actualHeightCm.toFixed(2)),
            declaredValueVnd: Number(declaredValueVnd),
            codValueVnd: Number(codVnd),
          },
        );
        return { ...target, quote };
      }),
    );
    const priced = results.flatMap((result) => {
      if (result.status !== 'fulfilled') return [];
      const { quote } = result.value;
      if (
        !quote.isDeliverable ||
        !Number.isSafeInteger(quote.quotedPriceVnd) ||
        quote.quotedPriceVnd === null ||
        quote.quotedPriceVnd < 0 ||
        (order.deliveryTier === 'EXPRESS' && quote.deliveryDays === null)
      )
        return [];
      return [result.value];
    });
    priced.sort((a, b) => {
      if (order.deliveryTier === 'EXPRESS')
        return (
          (a.quote.deliveryDays ?? Infinity) -
            (b.quote.deliveryDays ?? Infinity) ||
          a.quote.quotedPriceVnd! - b.quote.quotedPriceVnd!
        );
      return (
        a.quote.quotedPriceVnd! - b.quote.quotedPriceVnd! ||
        (a.quote.deliveryDays ?? Infinity) - (b.quote.deliveryDays ?? Infinity)
      );
    });
    const seen = new Set<string>();
    const ranked = priced.filter(({ account }) => {
      if (seen.has(account.carrierId)) return false;
      seen.add(account.carrierId);
      return true;
    });
    if (!ranked.length) throw dispatchFailure('NO_API_QUOTE');
    const candidates: DispatchCandidate[] = ranked.map(
      ({ account, service, serviceCode, quote }) => ({
        accountId: account.id,
        carrierId: account.carrierId,
        carrierCode: account.orcaCarrier.code,
        serviceId: service.id,
        serviceCode,
        purchaseVnd: String(quote.quotedPriceVnd),
        rateCardId: null,
        rateCardVersion: null,
        chargeableWeightG: packing.actualWeightG,
      }),
    );
    const snapshot = parseDispatchSnapshot({
      version: 2,
      packingVersion: packing.version,
      contractId: contract.id,
      freightTariffId: contract.freightTariffVersionId,
      freightLineId: null,
      sellerFeeVnd: candidates[0]!.purchaseVnd,
      codVnd,
      declaredValueVnd,
      environment,
      candidates,
      ruleId: rule?.ruleId ?? null,
      ruleVersion: rule?.ruleVersion ?? null,
    });
    return this.repository.createIntent(job, snapshot, {
      priceSource: 'CARRIER_API_PREBOOK',
      quotedAt: new Date().toISOString(),
      deliveryTier: order.deliveryTier,
      quotedCandidates: ranked.map(({ account, service, quote }) => ({
        carrierAccountId: account.id,
        serviceId: service.id,
        priceVnd: quote.quotedPriceVnd,
        deliveryDays: quote.deliveryDays,
        feeBreakdown: quote.feeBreakdown,
      })),
    } as Prisma.InputJsonValue);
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
      const account = await this.directory.resolve(
        this.repository.context(job),
        candidate.accountId,
        row.warehouseId,
        lease.snapshot.environment,
      );
      if (lease.recover) {
        const result = await this.client.resolve(account, row.bookingRef);
        if (result.kind === 'UNRESOLVED') {
          await this.repository.defer(job, lease, result.reason, true, 30000);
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
            null,
          );
          return;
        }
        const { packing, codVnd, declaredValueVnd, returnCase } =
          await this.repository.loadPacked(job);
        if (packing.version !== lease.snapshot.packingVersion)
          throw dispatchFailure('PACKING_CHANGED');
        if (
          codVnd !== lease.snapshot.codVnd ||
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
          codVnd,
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
        attemptId = await this.repository.requested(
          job,
          lease,
          createHash('sha256').update(JSON.stringify(parcel)).digest('hex'),
        );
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
              30000,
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
