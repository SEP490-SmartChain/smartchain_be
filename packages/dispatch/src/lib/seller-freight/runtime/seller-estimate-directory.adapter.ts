import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  SellerCarrierMaterialPort,
  type SellerCarrierQuoteMaterial,
  type SellerOriginInfo,
} from '@orca/catalog';
import {
  parseRuleDefinition,
  RuleEngine,
  type RuleCondition,
} from '@orca/rules';

import {
  TIERS,
  type CarrierAnswer,
  type EstimateInput,
  type Origin,
  type QuoteActor,
  type QuoteCandidate,
  type Tier,
  type TierCandidates,
} from '../shared/entities';
import {
  CarrierPreviewPort,
  EstimateDirectoryPort,
  OriginScopePort,
} from '../shared/ports';

const API_PRICED_CARRIERS = new Set<'GHN' | 'GHTK'>(['GHN', 'GHTK']);

function hasDeliveryTierCondition(condition: RuleCondition): boolean {
  return condition.kind === 'PREDICATE'
    ? condition.field === 'deliveryTier'
    : condition.conditions.some(hasDeliveryTierCondition);
}

@Injectable()
export class SellerEstimateDirectoryAdapter
  implements OriginScopePort, EstimateDirectoryPort, CarrierPreviewPort
{
  private readonly materialByInput = new WeakMap<
    EstimateInput,
    Promise<SellerCarrierQuoteMaterial>
  >();

  constructor(
    private readonly materialPort: SellerCarrierMaterialPort,
    private readonly ruleEngine: RuleEngine,
    private readonly config: ConfigService,
  ) {}

  async list(actor: QuoteActor): Promise<Origin[]> {
    const origins = await this.materialPort.listOrigins({
      tenantId: actor.tenantId,
      sellerUserId: actor.sellerUserId,
    });
    return origins.map((origin: SellerOriginInfo) => ({
      id: origin.id,
      code: origin.code,
      name: origin.name,
    }));
  }

  async require(actor: QuoteActor, warehouseId: string): Promise<Origin> {
    const origin = await this.materialPort.requireOrigin(
      {
        tenantId: actor.tenantId,
        sellerUserId: actor.sellerUserId,
      },
      warehouseId,
    );
    return {
      id: origin.id,
      code: origin.code,
      name: origin.name,
    };
  }

  async eligible(
    actor: QuoteActor,
    input: EstimateInput,
    options?: { readonly includeAllEligible?: boolean },
  ): Promise<readonly TierCandidates[]> {
    const material = await this.getMaterial(actor, input);
    const parsedSnapshots = material.rules.flatMap((ruleRow) => {
      if (
        !ruleRow.snapshot ||
        typeof ruleRow.snapshot !== 'object' ||
        Array.isArray(ruleRow.snapshot) ||
        !('definition' in ruleRow.snapshot)
      ) {
        return [];
      }
      try {
        const def = parseRuleDefinition(
          (ruleRow.snapshot as { definition: unknown }).definition,
        );
        return [
          {
            id: ruleRow.id,
            version: ruleRow.publishedVersion,
            kind: def.kind,
            priority: def.priority,
            isEnabled: true,
            exceptionTenantId: def.exceptionTenantId,
            condition: def.condition,
            action: def.action,
          },
        ];
      } catch {
        return [];
      }
    });

    const tierScopedRules = parsedSnapshots.filter((snapshot) =>
      hasDeliveryTierCondition(snapshot.condition),
    );

    return TIERS.map((tier: Tier): TierCandidates => {
      const matched = this.ruleEngine.evaluate('CARRIER', {
        rules: tierScopedRules,
        tenantId: actor.tenantId,
        provinceCode: input.toProvinceCode,
        wardCode: input.toWardCode,
        warehouseId: input.originWarehouseId,
        weightG: input.parcel.weightG,
        itemCount: input.parcel.itemCount,
        codAmountVnd: input.codVnd,
        isCod: input.codVnd !== '0',
        deliveryTier: tier,
      });

      const chosen = matched?.action['carrierServiceId'];
      const fallbacks = matched?.action['fallbackServiceIds'];
      const hasOrderedRule = typeof chosen === 'string';
      const ruleServiceIds = hasOrderedRule
        ? [
            chosen,
            ...(Array.isArray(fallbacks)
              ? fallbacks.filter((v): v is string => typeof v === 'string')
              : []),
          ]
        : [];
      const allServiceIds = material.services.map((service) => service.id);
      const serviceIds = hasOrderedRule
        ? options?.includeAllEligible
          ? [...ruleServiceIds, ...allServiceIds]
          : ruleServiceIds
        : allServiceIds;

      const candidates: QuoteCandidate[] = [];
      const seenServiceIds = new Set<string>();
      for (const serviceId of serviceIds) {
        if (seenServiceIds.has(serviceId)) continue;
        seenServiceIds.add(serviceId);
        const service = material.services.find((item) => item.id === serviceId);
        const account = material.accounts.find(
          (item) => item.carrierId === service?.carrierId,
        );
        if (
          !service ||
          !account ||
          !API_PRICED_CARRIERS.has(account.carrierCode)
        ) {
          continue;
        }
        const serviceCode = this.resolveProviderServiceCode(
          service.id,
          service.code,
          account.carrierCode,
        );
        if (!serviceCode) {
          continue;
        }
        candidates.push({
          providerKey: `${account.id}:${service.id}:${serviceCode}`,
          serviceId: service.id,
          carrierId: account.carrierId,
          carrierCode: account.carrierCode,
          serviceName: service.name ?? service.code,
          maxWeightG: service.maxWeightG,
          maxLengthCm: service.maxLengthCm,
          maxWidthCm: service.maxWidthCm,
          maxHeightCm: service.maxHeightCm,
          maxDimensionSumCm: service.maxDimensionSumCm,
        });
      }

      return {
        tier,
        selection: hasOrderedRule ? 'ORDERED_RULE' : 'RANK_BY_TIER',
        candidates,
        ...(hasOrderedRule && options?.includeAllEligible
          ? { preferredServiceIds: ruleServiceIds }
          : {}),
      };
    });
  }

  async ask(
    actor: QuoteActor,
    input: EstimateInput,
    candidate: QuoteCandidate,
  ): Promise<CarrierAnswer> {
    const material = await this.getMaterial(actor, input);
    const service = material.services.find(
      (item) => item.id === candidate.serviceId,
    );
    const account = material.accounts.find(
      (item) =>
        item.carrierId === candidate.carrierId &&
        `${item.id}:${candidate.serviceId}:` ===
          candidate.providerKey.slice(
            0,
            item.id.length + candidate.serviceId.length + 2,
          ),
    );
    if (!service || !account) {
      return { kind: 'FAILED', reason: 'NO_QUOTE' };
    }
    const serviceCode = this.resolveProviderServiceCode(
      service.id,
      service.code,
      account.carrierCode,
    );
    if (!serviceCode) {
      return { kind: 'FAILED', reason: 'NO_QUOTE' };
    }

    const endpoint = material.endpoints.find(
      (ep) =>
        ep.carrierCode === account.carrierCode &&
        ep.environment === account.environment,
    );
    const zone = material.zones.find((z) => z.carrierId === account.carrierId);

    return this.materialPort.previewQuote({
      carrierAccount: account,
      serviceCode,
      serviceId: service.id,
      originGeo: material.originGeo,
      destinationGeo: material.destinationGeo,
      zoneEtaDays: zone?.etaDays ?? null,
      resolvedBaseUrl: endpoint?.baseUrl,
      weightG: input.parcel.weightG,
      lengthCm: input.parcel.lengthCm,
      widthCm: input.parcel.widthCm,
      heightCm: input.parcel.heightCm,
      declaredValueVnd: Number(input.declaredValueVnd),
      codValueVnd: Number(input.codVnd),
    });
  }

  private getMaterial(
    actor: QuoteActor,
    input: EstimateInput,
  ): Promise<SellerCarrierQuoteMaterial> {
    const existing = this.materialByInput.get(input);
    if (existing) {
      return existing;
    }
    const pending = this.materialPort.loadQuoteMaterial(
      {
        tenantId: actor.tenantId,
        sellerUserId: actor.sellerUserId,
      },
      {
        warehouseId: input.originWarehouseId,
        toProvinceCode: input.toProvinceCode,
        toWardCode: input.toWardCode,
      },
    );
    this.materialByInput.set(input, pending);
    return pending;
  }

  private resolveProviderServiceCode(
    id: string,
    code: string,
    carrierCode: 'GHN' | 'GHTK',
  ): string | null {
    const known = (value: string) =>
      ['2', '5', 'road', 'fly'].includes(value.toLowerCase());
    if (known(code)) return code.toLowerCase();

    try {
      const raw = JSON.parse(
        this.config.get<string>('DISPATCH_SERVICE_MAPPING_JSON') ?? '{}',
      ) as Record<string, unknown>;
      const mapped =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? raw[id]
          : undefined;
      if (typeof mapped === 'string' && known(mapped)) {
        return mapped.toLowerCase();
      }
      if (carrierCode === 'GHN' && (mapped === '2' || mapped === '5')) {
        return mapped;
      }
    } catch {
      return null;
    }
    return null;
  }
}
