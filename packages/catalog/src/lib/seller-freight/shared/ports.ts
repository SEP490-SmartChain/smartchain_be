import type { DeploymentEnvironment } from '@prisma/client';

export type SellerFreightScopeMode =
  | 'SELECTED'
  | 'LEGACY'
  | 'NO_CONTRACT'
  | 'TENANT_SUSPENDED'
  | 'INCONSISTENT';

export interface SellerOriginInfo {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export interface SellerGeoNode {
  readonly code: string;
  readonly type: 'PROVINCE' | 'DISTRICT' | 'WARD';
  readonly name: string;
  readonly parent: SellerGeoNode | null;
  readonly locationMappings?: readonly {
    readonly carrierId: string;
    readonly carrierLocationCode: string;
  }[];
}

export interface SellerCarrierAccountMaterial {
  readonly id: string;
  readonly carrierId: string;
  readonly carrierCode: 'GHN' | 'GHTK';
  readonly environment: DeploymentEnvironment;
  readonly keyVersion: string;
  readonly encryptedCredentials: unknown;
  readonly pickupMapping: unknown;
}

export interface SellerCarrierServiceMaterial {
  readonly id: string;
  readonly code: string;
  readonly name?: string;
  readonly carrierId: string;
  readonly maxWeightG: number | null;
  readonly maxLengthCm: number | null;
  readonly maxWidthCm: number | null;
  readonly maxHeightCm: number | null;
  readonly maxDimensionSumCm: number | null;
}

export interface SellerCarrierZoneMaterial {
  readonly carrierId: string;
  readonly etaDays: number;
}

export interface SellerCarrierRuleMaterial {
  readonly id: string;
  readonly publishedVersion: number;
  readonly snapshot: unknown;
}

export interface SellerCarrierEndpointMaterial {
  readonly carrierCode: string;
  readonly environment: DeploymentEnvironment;
  readonly baseUrl: string;
  readonly apiVersion: string | null;
}

export interface SellerCarrierQuoteMaterial {
  readonly origin: SellerOriginInfo;
  readonly originGeo: SellerGeoNode;
  readonly destinationGeo: SellerGeoNode;
  readonly accounts: readonly SellerCarrierAccountMaterial[];
  readonly services: readonly SellerCarrierServiceMaterial[];
  readonly zones: readonly SellerCarrierZoneMaterial[];
  readonly rules: readonly SellerCarrierRuleMaterial[];
  readonly endpoints: readonly SellerCarrierEndpointMaterial[];
}

export interface SellerQuoteScenario {
  readonly carrierAccount: SellerCarrierAccountMaterial;
  readonly serviceCode: string;
  readonly serviceId: string;
  readonly originGeo: SellerGeoNode;
  readonly destinationGeo: SellerGeoNode;
  readonly zoneEtaDays: number | null;
  readonly resolvedBaseUrl?: string;
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly declaredValueVnd: number;
  readonly codValueVnd: number;
}

export type SellerQuotePreviewOutcome =
  | {
      readonly kind: 'PRICED';
      readonly amountVnd: string;
      readonly deliveryDays: number | null;
    }
  | {
      readonly kind: 'FAILED';
      readonly reason:
        | 'TEMPORARY'
        | 'ADDRESS_UNMAPPED'
        | 'ETA_UNAVAILABLE'
        | 'NO_QUOTE'
        | 'UNSERVICEABLE';
    };

export abstract class SellerCarrierMaterialPort {
  abstract listOrigins(actor: {
    readonly tenantId: string;
    readonly sellerUserId: string;
  }): Promise<SellerOriginInfo[]>;

  abstract requireOrigin(
    actor: {
      readonly tenantId: string;
      readonly sellerUserId: string;
    },
    warehouseId: string,
  ): Promise<SellerOriginInfo>;

  abstract loadQuoteMaterial(
    actor: {
      readonly tenantId: string;
      readonly sellerUserId: string;
    },
    params: {
      readonly warehouseId: string;
      readonly toProvinceCode: string;
      readonly toWardCode: string;
    },
  ): Promise<SellerCarrierQuoteMaterial>;

  abstract previewQuote(
    scenario: SellerQuoteScenario,
  ): Promise<SellerQuotePreviewOutcome>;
}
