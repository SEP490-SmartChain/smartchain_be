import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentEnvironment, Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext } from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { CarrierRateQuoteService } from '../../services/carrier-rate-quote.service';
import {
  SellerCarrierMaterialPort,
  type SellerCarrierAccountMaterial,
  type SellerCarrierEndpointMaterial,
  type SellerCarrierQuoteMaterial,
  type SellerCarrierRuleMaterial,
  type SellerCarrierServiceMaterial,
  type SellerCarrierZoneMaterial,
  type SellerFreightScopeMode,
  type SellerGeoNode,
  type SellerOriginInfo,
  type SellerQuotePreviewOutcome,
  type SellerQuoteScenario,
} from '../shared';

interface SqlOriginRow {
  readonly scopeMode: SellerFreightScopeMode;
  readonly warehouseId: string | null;
  readonly code: string | null;
  readonly name: string | null;
}

interface SqlQuoteMaterialRow {
  readonly status: string;
  readonly origin: unknown;
  readonly originGeo: unknown;
  readonly destinationGeo: unknown;
  readonly accounts: unknown;
  readonly services: unknown;
  readonly zones: unknown;
  readonly rules: unknown;
  readonly endpoints: unknown;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PrismaSellerFreightCatalogAdapter
  implements SellerCarrierMaterialPort
{
  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
    private readonly quoteService: CarrierRateQuoteService,
  ) {}

  async listOrigins(actor: {
    readonly tenantId: string;
    readonly sellerUserId: string;
  }): Promise<SellerOriginInfo[]> {
    const context = orcaDatabaseContext(
      {
        userId: actor.sellerUserId,
        tenantId: actor.tenantId,
        actorScope: 'TENANT',
        roles: ['SELLER_OWNER'],
        permissions: [],
        sellerStatus: 'ACTIVE',
      },
      'freight_quote.read',
    );

    const rows = await this.db.withOrcaActor(context, (tx) =>
      tx.$queryRaw<SqlOriginRow[]>(
        Prisma.sql`SELECT "scopeMode", "warehouseId", code, name FROM public.orca_seller_freight_origins()`,
      ),
    );

    const first = rows[0];
    if (!first) {
      return [];
    }
    if (first.scopeMode === 'TENANT_SUSPENDED') {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.ACCOUNT_SUSPENDED',
        message: 'Seller account is suspended',
      });
    }
    if (first.scopeMode !== 'SELECTED') {
      return [];
    }

    const origins: SellerOriginInfo[] = [];
    for (const row of rows) {
      if (row.warehouseId && row.code && row.name) {
        origins.push({
          id: row.warehouseId,
          code: row.code,
          name: row.name,
        });
      }
    }
    return origins;
  }

  async requireOrigin(
    actor: {
      readonly tenantId: string;
      readonly sellerUserId: string;
    },
    warehouseId: string,
  ): Promise<SellerOriginInfo> {
    if (!UUID_REGEX.test(warehouseId)) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
        message: 'Origin warehouse is unavailable for this seller contract',
      });
    }
    const origins = await this.listOrigins(actor);
    const matched = origins.find((origin) => origin.id === warehouseId);
    if (!matched) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
        message: 'Origin warehouse is unavailable for this seller contract',
      });
    }
    return matched;
  }

  async loadQuoteMaterial(
    actor: {
      readonly tenantId: string;
      readonly sellerUserId: string;
    },
    params: {
      readonly warehouseId: string;
      readonly toProvinceCode: string;
      readonly toWardCode: string;
    },
  ): Promise<SellerCarrierQuoteMaterial> {
    if (!UUID_REGEX.test(params.warehouseId)) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
        message: 'Origin warehouse is unavailable for this seller contract',
      });
    }

    const context = orcaDatabaseContext(
      {
        userId: actor.sellerUserId,
        tenantId: actor.tenantId,
        actorScope: 'TENANT',
        roles: ['SELLER_OWNER'],
        permissions: [],
        sellerStatus: 'ACTIVE',
      },
      'freight_quote.read',
    );
    const environment = this.resolveEnvironment();

    const rows = await this.db.withOrcaActor(context, (tx) =>
      tx.$queryRaw<SqlQuoteMaterialRow[]>(
        Prisma.sql`SELECT status, origin, "originGeo", "destinationGeo", accounts, services, zones, rules, endpoints FROM public.orca_seller_freight_quote_material(${params.warehouseId}::uuid, ${environment}::"DeploymentEnvironment", ${params.toProvinceCode}::text, ${params.toWardCode}::text)`,
      ),
    );

    const row = rows[0];
    if (
      !row ||
      row.status === 'NO_CONTRACT' ||
      row.status === 'LEGACY' ||
      row.status === 'INCONSISTENT' ||
      row.status === 'ORIGIN_UNAVAILABLE'
    ) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
        message: 'Origin warehouse is unavailable for this seller contract',
      });
    }
    if (row.status === 'TENANT_SUSPENDED') {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.ACCOUNT_SUSPENDED',
        message: 'Seller account is suspended',
      });
    }
    if (row.status === 'INVALID_ADDRESS') {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'FREIGHT_ESTIMATE.INVALID_DESTINATION',
        message: 'Destination province and ward do not match an active address',
      });
    }
    if (
      row.status !== 'OK' ||
      !row.origin ||
      !row.originGeo ||
      !row.destinationGeo
    ) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
        message: 'Origin warehouse is unavailable for this seller contract',
      });
    }

    return {
      origin: row.origin as SellerOriginInfo,
      originGeo: row.originGeo as SellerGeoNode,
      destinationGeo: row.destinationGeo as SellerGeoNode,
      accounts: Array.isArray(row.accounts)
        ? (row.accounts as SellerCarrierAccountMaterial[])
        : [],
      services: Array.isArray(row.services)
        ? (row.services as SellerCarrierServiceMaterial[])
        : [],
      zones: Array.isArray(row.zones)
        ? (row.zones as SellerCarrierZoneMaterial[])
        : [],
      rules: Array.isArray(row.rules)
        ? (row.rules as SellerCarrierRuleMaterial[])
        : [],
      endpoints: Array.isArray(row.endpoints)
        ? (row.endpoints as SellerCarrierEndpointMaterial[])
        : [],
    };
  }

  previewQuote(
    scenario: SellerQuoteScenario,
  ): Promise<SellerQuotePreviewOutcome> {
    return this.quoteService.quoteAuthorizedSellerMaterial(scenario);
  }

  private resolveEnvironment(): DeploymentEnvironment {
    const configured = this.config.get<string>('DISPATCH_CARRIER_ENVIRONMENT');
    if (configured === 'PRODUCTION') return DeploymentEnvironment.PRODUCTION;
    if (configured === 'SANDBOX') return DeploymentEnvironment.SANDBOX;
    return this.config.get<string>('NODE_ENV') === 'production'
      ? DeploymentEnvironment.PRODUCTION
      : DeploymentEnvironment.SANDBOX;
  }
}
