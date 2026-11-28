import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DeploymentEnvironment, Prisma } from '@prisma/client';

import {
  CarrierRateQuoteService,
  DispatchCarrierDirectory,
  type CarrierQuoteResult,
} from '@orca/catalog';
import type { OrcaSystemRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import {
  DispatchRuleReader,
  RuleEngine,
  type RuleCondition,
} from '@orca/rules';

import {
  orderQuotesByRule,
  rankCarrierQuotes,
  type DeliveryTier,
} from '../domain/carrier-quote-ranking';
import type { DispatchCandidate } from '../domain/dispatch-snapshot';
import { dispatchFailure } from '../domain/dispatch-state';

/** Carriers with a verified fee quote contract (see docs/API-DIRECT-FREIGHT-PRICING.md). */
const API_PRICED_CARRIERS = ['GHN', 'GHTK'] as const;

export interface CarrierPricingRequest {
  readonly context: OrcaSystemRlsContext;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly environment: DeploymentEnvironment;
  readonly direction: 'OUTBOUND' | 'RETURN';
  readonly tier: DeliveryTier;
  /** Ward the carrier picks up from: the warehouse (outbound) or the customer (return). */
  readonly originWardCode: string;
  readonly destinationWardCode: string;
  /** Recipient province for tier-scoped carrier rules (outbound only). */
  readonly destinationProvinceCode: string;
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly itemCount: number;
  readonly declaredValueVnd: string;
  readonly codVnd: string;
  readonly serviceId?: string;
  /** When true (manual Seller alternative selection), include all active connected services while keeping any matched Admin rule ordered first. */
  readonly ignoreRuleFilter?: boolean;
}

export interface CarrierPricingResult {
  /** Ranked bookable candidates; index 0 is booked first, the rest are failover. */
  readonly candidates: DispatchCandidate[];
  readonly ruleId: string | null;
  readonly ruleVersion: number | null;
  /** Frozen pricing evidence stored as the shipment rating snapshot. */
  readonly evidence: Prisma.InputJsonValue;
}

function hasDeliveryTier(condition: RuleCondition): boolean {
  return condition.kind === 'PREDICATE'
    ? condition.field === 'deliveryTier'
    : condition.conditions.some(hasDeliveryTier);
}

/**
 * Single place that prices a packed parcel: it asks every connected GHN/GHTK account of the warehouse
 * for its negotiated API price and ranks the answers by delivery tier. A carrier that errors or has no
 * price simply drops out, so another carrier is booked instead; no manual rate card is read.
 */
@Injectable()
export class CarrierPricingService {
  private readonly logger = new Logger(CarrierPricingService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly directory: DispatchCarrierDirectory,
    private readonly carrierQuotes: CarrierRateQuoteService,
    private readonly rules: DispatchRuleReader,
    private readonly engine: RuleEngine,
  ) {}

  /** Maps a catalogue service to the carrier's own service code (GHN 2/5, GHTK road/fly). */
  providerService(id: string, code: string, carrier: string): string {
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

  async price(request: CarrierPricingRequest): Promise<CarrierPricingResult> {
    const [accounts, services, snapshots] = await Promise.all([
      this.directory.accounts(
        request.context,
        request.warehouseId,
        request.environment,
      ),
      this.directory.services(request.context),
      request.direction === 'OUTBOUND'
        ? this.rules.effective(request.context, request.warehouseId)
        : Promise.resolve([]),
    ]);
    // Only tier-scoped rules steer API-priced parcels; returns are always priced by cost.
    const rule =
      request.direction === 'OUTBOUND'
        ? this.engine.evaluate('CARRIER', {
            rules: snapshots.filter((snapshot) =>
              hasDeliveryTier(snapshot.condition),
            ),
            tenantId: request.tenantId,
            provinceCode: request.destinationProvinceCode,
            wardCode: request.destinationWardCode,
            warehouseId: request.warehouseId,
            weightG: request.weightG,
            itemCount: request.itemCount,
            codAmountVnd: request.codVnd,
            isCod: request.codVnd !== '0',
            deliveryTier: request.tier,
          })
        : null;
    const chosen = rule?.action['carrierServiceId'];
    const fallbacks = rule?.action['fallbackServiceIds'];
    const ruleServiceIds =
      typeof chosen === 'string'
        ? [
            chosen,
            ...(Array.isArray(fallbacks)
              ? fallbacks.filter((v): v is string => typeof v === 'string')
              : []),
          ]
        : [];
    const allServiceIds = services.map((service) => service.id);
    const serviceIds = request.serviceId
      ? [request.serviceId]
      : request.ignoreRuleFilter
        ? [...ruleServiceIds, ...allServiceIds]
        : ruleServiceIds.length
          ? ruleServiceIds
          : allServiceIds;
    const targets = [...new Set(serviceIds)].flatMap((serviceId) => {
      const service = services.find((item) => item.id === serviceId);
      const account = accounts.find(
        (item) => item.carrierId === service?.carrierId,
      );
      if (
        !service ||
        !account ||
        !API_PRICED_CARRIERS.some((code) => code === account.orcaCarrier.code)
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
    const settled = await Promise.allSettled(
      targets.map(async (target) => ({
        ...target,
        quote: await this.carrierQuotes.quote(
          request.context,
          target.account.id,
          {
            serviceId: target.service.id,
            originDivisionCode: request.originWardCode,
            destinationDivisionCode: request.destinationWardCode,
            weightG: request.weightG,
            lengthCm: request.lengthCm,
            widthCm: request.widthCm,
            heightCm: request.heightCm,
            declaredValueVnd: Number(request.declaredValueVnd),
            codValueVnd: Number(request.codVnd),
            useAccountPickup: request.direction === 'OUTBOUND',
          },
        ),
      })),
    );
    const failed = settled.filter((result) => result.status === 'rejected');
    if (failed.length)
      this.logger.warn({
        event: 'carrier_quote_unavailable',
        direction: request.direction,
        warehouseId: request.warehouseId,
        failedQuotes: failed.length,
        totalQuotes: settled.length,
      });
    const priced = settled.flatMap((result) => {
      if (result.status !== 'fulfilled') return [];
      const quote: CarrierQuoteResult = result.value.quote;
      if (!quote.isDeliverable || quote.quotedPriceVnd === null) return [];
      return [
        {
          ...result.value,
          carrierId: result.value.account.carrierId,
          priceVnd: quote.quotedPriceVnd,
          deliveryDays: quote.deliveryDays,
        },
      ];
    });
    // A matched rule fixes the booking order (main service, then its fallbacks); without one the
    // seller's tier ranks every connected carrier by API price/estimate. When ignoreRuleFilter is set
    // (Seller manual service selection), keep matched rule services first and append every remaining
    // active carrier that returned a valid quote.
    let ranked: typeof priced;
    if (request.ignoreRuleFilter && !request.serviceId) {
      const preferred = ruleServiceIds.length
        ? orderQuotesByRule(priced, ruleServiceIds, (quote) => quote.service.id)
        : [];
      const seen = new Set(preferred.map((quote) => quote.service.id));
      const others = priced.filter((quote) => !seen.has(quote.service.id));
      const rankedOthers = rankCarrierQuotes(others, request.tier);
      for (const quote of rankedOthers) seen.add(quote.service.id);
      const unrankedPriced = others
        .filter((quote) => !seen.has(quote.service.id))
        .sort(
          (a, b) =>
            a.priceVnd - b.priceVnd ||
            a.carrierId.localeCompare(b.carrierId) ||
            a.service.id.localeCompare(b.service.id),
        );
      ranked = [...preferred, ...rankedOthers, ...unrankedPriced];
    } else {
      ranked =
        request.serviceId || typeof chosen === 'string'
          ? orderQuotesByRule(priced, serviceIds, (quote) => quote.service.id)
          : rankCarrierQuotes(priced, request.tier);
    }
    // A carrier outage is not "no carrier serves this parcel": defer and retry instead of opening
    // an operational exception (the relay backs off; see orca_dispatch_defer_event).
    if (
      !ranked.length &&
      failed.some(
        (result) =>
          result.reason instanceof ApplicationError && result.reason.retryable,
      )
    )
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'DISPATCH.QUOTE_UNAVAILABLE',
        message: 'Carrier fee quotes are temporarily unavailable.',
        retryable: true,
      });
    if (!ranked.length) throw dispatchFailure('NO_API_QUOTE');
    return {
      candidates: ranked.map(({ account, service, serviceCode, priceVnd }) => ({
        accountId: account.id,
        carrierId: account.carrierId,
        carrierCode: account.orcaCarrier.code,
        serviceId: service.id,
        serviceCode,
        serviceName: service.name,
        purchaseVnd: String(priceVnd),
        rateCardId: null,
        rateCardVersion: null,
        chargeableWeightG: request.weightG,
      })),
      ruleId: rule?.ruleId ?? null,
      ruleVersion: rule?.ruleVersion ?? null,
      evidence: {
        priceSource: 'CARRIER_API_PREBOOK',
        direction: request.direction,
        deliveryTier: request.tier,
        quotedAt: new Date().toISOString(),
        quotedCandidates: ranked.map(({ account, service, quote }) => ({
          carrierAccountId: account.id,
          serviceId: service.id,
          priceVnd: quote.quotedPriceVnd,
          deliveryDays: quote.deliveryDays,
          feeBreakdown: quote.feeBreakdown,
        })),
      },
    };
  }
}
