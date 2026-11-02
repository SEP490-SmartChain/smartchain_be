import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { RatingCatalogueService } from '@orca/catalog';
import type { OrcaPlatformRlsContext, OrcaSystemRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { RatingCache } from '../adapters/rating-cache';
import {
  calculateFreight,
  chargeableWeight,
  laneFor,
  ratingError,
} from '../domain/freight';
import { isParcelQuote, type ParcelQuote } from '../domain/quote';
import type { ParcelPreviewDto, RatingPreviewDto } from '../dto/tariff.dto';
import { TariffRepository } from '../repositories/tariff.repository';

@Injectable()
export class RatingService {
  constructor(
    private readonly tariffs: TariffRepository,
    private readonly catalogue: RatingCatalogueService,
    private readonly config: ConfigService,
    private readonly cache: RatingCache,
  ) {}

  /** Authorized simulation only. Booking must validate PACKED/contract and freeze this snapshot. */
  async preview(context: OrcaPlatformRlsContext, input: RatingPreviewDto) {
    return this.quote(context, input);
  }
  async finalQuote(context: OrcaSystemRlsContext, input: RatingPreviewDto) {
    if (
      context.systemJob !== 'dispatch_booking' ||
      !context.jobId ||
      !context.tenantId ||
      input.parcels.length !== 1 ||
      input.parcels[0]?.packageId !== context.jobId
    )
      throw ratingError('INVALID_WORKER_SCOPE');
    return { ...(await this.quote(context, input)), preview: false };
  }
  private async quote(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    input: RatingPreviewDto,
  ) {
    if (input.parcels.length < 1 || input.parcels.length > 3)
      throw ratingError('INVALID_PARCEL_COUNT');
    if (
      new Set(input.parcels.map((p) => p.packageId)).size !==
      input.parcels.length
    )
      throw ratingError('DUPLICATE_PACKAGE');
    const at = new Date();
    const [tariffs, services] = await Promise.all([
      this.tariffs.effective(context, input.sellerTariffId, at),
      this.catalogue.services(context),
    ]);
    let regions: unknown;
    try {
      regions = JSON.parse(
        this.config.get<string>('RATING_PROVINCE_REGIONS_JSON') ?? '{}',
      );
    } catch {
      throw ratingError('UNKNOWN_REGION');
    }
    if (!regions || typeof regions !== 'object' || Array.isArray(regions))
      throw ratingError('UNKNOWN_REGION');
    const provinceRegions = regions as Record<string, unknown>;
    const results: Array<
      | ParcelQuote
      | {
          packageId: string;
          warehouseId: string;
          errorCode: string;
          complete: false;
        }
    > = [];
    for (const parcel of input.parcels) {
      try {
        const origin = await this.catalogue.origin(context, parcel.warehouseId);
        const region =
          parcel.destinationProvince === origin.provinceCode
            ? origin.region
            : provinceRegions[parcel.destinationProvince];
        if (typeof region !== 'string' || !region)
          throw ratingError('UNKNOWN_REGION');
        const lane = laneFor(
          origin.provinceCode,
          parcel.destinationProvince,
          origin.region,
          region,
        );
        const zones = await this.catalogue.zones(
          context,
          parcel.direction === 'RETURN'
            ? parcel.destinationProvince
            : origin.provinceCode,
          parcel.direction === 'RETURN'
            ? origin.provinceCode
            : parcel.destinationProvince,
        );
        const source = {
          parcel,
          lane,
          origin,
          regions: provinceRegions,
          tariffs,
          services,
          zones,
          volumeCount: input.volumeCount,
        };
        const result = await this.cache.load(
          context.actorScope === 'PLATFORM'
            ? context.platformUserId
            : `dispatch-${context.tenantId}-${context.jobId}`,
          source,
          (): ParcelQuote => {
            const sellBands = tariffs.seller.bands.filter(
              (b) => b.direction === parcel.direction && b.laneCode === lane,
            );
            const applicable = sellBands.filter((b) => {
              const weight = chargeableWeight(
                parcel,
                b.policy,
              ).roundedWeightGram;
              return (
                weight >= b.minWeightG &&
                (b.maxWeightG === null || weight < b.maxWeightG)
              );
            });
            if (applicable.length !== 1)
              throw ratingError('MISSING_OR_AMBIGUOUS_SELL_BAND');
            const sellBand = applicable[0];
            if (!sellBand) throw ratingError('MISSING_BAND');
            const seller = calculateFreight(
              parcel,
              sellBand,
              sellBand.policy,
              parcel.direction,
              parcel.declaredValueVnd,
            );
            const candidates = services.map((service) => {
              const purchaseVolumeCount =
                context.actorScope === 'SYSTEM'
                  ? service.carrier.monthlyPurchaseVolumeCount
                  : input.volumeCount;
              try {
                this.eligible(parcel, service);
                const zone = zones.find(
                  (z) => z.carrierId === service.carrierId,
                )?.zone;
                if (!zone) throw ratingError('NO_COVERAGE');
                const cards = tariffs.purchase.filter(
                  (c) =>
                    c.serviceId === service.id &&
                    c.zone === zone &&
                    purchaseVolumeCount >= c.volumeTierMin &&
                    (c.volumeTierMax === null ||
                      purchaseVolumeCount < c.volumeTierMax),
                );
                if (cards.length !== 1)
                  throw ratingError('MISSING_OR_AMBIGUOUS_PURCHASE_CARD');
                const card = cards[0];
                if (!card) throw ratingError('MISSING_BAND');
                const weight = chargeableWeight(
                  parcel,
                  card.policy,
                ).roundedWeightGram;
                if (service.maxWeightG !== null && weight > service.maxWeightG)
                  throw ratingError('SERVICE_LIMIT');
                const bands = card.bands.filter(
                  (b) =>
                    weight >= b.minWeightG &&
                    (b.maxWeightG === null || weight < b.maxWeightG),
                );
                const band = bands[0];
                if (bands.length !== 1 || !band)
                  throw ratingError('MISSING_BAND');
                return {
                  carrierId: service.carrierId,
                  serviceId: service.id,
                  purchaseVolumeCount,
                  rateCardId: band.id,
                  groupId: card.id,
                  version: card.version,
                  eligible: true as const,
                  reason: null,
                  purchase: calculateFreight(
                    parcel,
                    band,
                    card.policy,
                    parcel.direction,
                    parcel.declaredValueVnd,
                  ),
                };
              } catch (error) {
                if (!(error instanceof Error) || !('code' in error))
                  throw error;
                return {
                  carrierId: service.carrierId,
                  serviceId: service.id,
                  purchaseVolumeCount,
                  eligible: false as const,
                  reason: String(error.code),
                  purchase: null,
                };
              }
            });
            return {
              packageId: parcel.packageId,
              warehouseId: parcel.warehouseId,
              lane,
              measurements: { ...parcel },
              sellerTariffId: tariffs.seller.id,
              sellerTariffVersion: tariffs.seller.versionNo,
              sellerTariffRevision: tariffs.seller.version,
              sellerLineId: sellBand.id,
              seller,
              candidates,
              complete: candidates.some((c) => c.eligible),
            };
          },
          isParcelQuote,
        );
        results.push(result);
      } catch (error) {
        if (!(error instanceof ApplicationError)) throw error;
        results.push({
          packageId: parcel.packageId,
          warehouseId: parcel.warehouseId,
          errorCode: error.code,
          complete: false,
        });
      }
    }
    return {
      version: 1,
      preview: true,
      ratedAt: at.toISOString(),
      complete: results.every((r) => r.complete),
      parcels: results,
      sellerTotalVnd: results.some((r) => !('seller' in r))
        ? null
        : results
            .reduce(
              (sum, r) =>
                'seller' in r ? sum + BigInt(r.seller.totalVnd) : sum,
              0n,
            )
            .toString(),
    };
  }
  private eligible(
    parcel: ParcelPreviewDto,
    service: Awaited<ReturnType<RatingCatalogueService['services']>>[number],
  ) {
    if (service.maxWeightG !== null && parcel.weightGram > service.maxWeightG)
      throw ratingError('SERVICE_LIMIT');
    const values = [parcel.lengthCm, parcel.widthCm, parcel.heightCm].map(
      (v) => new Prisma.Decimal(v),
    );
    const limits = [
      service.maxLengthCm,
      service.maxWidthCm,
      service.maxHeightCm,
    ];
    values.forEach((v, i) => {
      const limit = limits[i];
      if (limit && v.gt(limit)) throw ratingError('SERVICE_LIMIT');
    });
    const sum = values.reduce((a, b) => a.plus(b), new Prisma.Decimal(0));
    if (service.maxDimensionSumCm && sum.gt(service.maxDimensionSumCm))
      throw ratingError('SERVICE_LIMIT');
  }
}
