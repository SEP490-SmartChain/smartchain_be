import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentEnvironment } from '@prisma/client';
import { PrismaService, type OrcaSystemRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import { CredentialCrypto } from '../adapters/credential-crypto';
import { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';

function fail(reason: string): never {
  throw new ApplicationError({
    category: 'BUSINESS_RULE',
    code: `DISPATCH.${reason}`,
    message: `Carrier configuration requires attention (${reason}).`,
  });
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail('INVALID_CARRIER_CONFIGURATION');
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024)
    return fail('INVALID_CARRIER_CONFIGURATION');
  return value;
}
@Injectable()
export class DispatchCarrierDirectory {
  constructor(
    private readonly db: PrismaService,
    private readonly crypto: CredentialCrypto,
    private readonly endpoints: CarrierEndpointResolver,
    private readonly config: ConfigService,
  ) {}
  private scope(context: OrcaSystemRlsContext): OrcaSystemRlsContext {
    if (
      context.systemJob !== 'dispatch_booking' ||
      !context.jobId ||
      !context.tenantId
    )
      return fail('INVALID_WORKER_SCOPE');
    return { ...context, action: 'shipment.read' };
  }
  async services(context: OrcaSystemRlsContext) {
    return this.db.withOrcaContext(this.scope(context), (tx) =>
      tx.carrierService.findMany({
        where: {
          isActive: true,
          deletedAt: null,
          carrier: { isActive: true, deletedAt: null },
        },
        select: { id: true, code: true, name: true, carrierId: true },
      }),
    );
  }
  async accounts(
    context: OrcaSystemRlsContext,
    warehouseId: string,
    environment: DeploymentEnvironment,
  ) {
    return this.db.withOrcaContext(this.scope(context), (tx) =>
      tx.carrierAccount.findMany({
        where: {
          warehouseId,
          environment,
          status: 'CONNECTED',
          orcaCarrier: { isActive: true, deletedAt: null },
        },
        select: {
          id: true,
          carrierId: true,
          warehouseId: true,
          environment: true,
          orcaCarrier: { select: { code: true } },
        },
        orderBy: { id: 'asc' },
      }),
    );
  }
  async resolve(
    context: OrcaSystemRlsContext,
    id: string,
    warehouseId: string,
    environment: DeploymentEnvironment,
  ) {
    const row = await this.db.withOrcaContext(this.scope(context), (tx) =>
      tx.carrierAccount.findFirst({
        where: {
          id,
          warehouseId,
          environment,
          status: 'CONNECTED',
          orcaCarrier: { isActive: true, deletedAt: null },
        },
        select: {
          carrierId: true,
          environment: true,
          encryptedCredentials: true,
          pickupMapping: true,
          keyVersion: true,
          orcaCarrier: { select: { code: true } },
        },
      }),
    );
    if (
      !row ||
      row.keyVersion !==
        this.config.get<string>('CREDENTIAL_ENCRYPTION_KEY_VERSION')
    )
      return fail('CARRIER_ACCOUNT_UNAVAILABLE');
    const code = row.orcaCarrier.code;
    if (code !== 'GHN' && code !== 'GHTK' && code !== 'VIETTEL_POST')
      return fail('UNSUPPORTED_CARRIER');
    const decrypted = this.crypto.decrypt(row.encryptedCredentials);
    const apiToken = text(decrypted['apiToken']);
    const mapping = object(row.pickupMapping);
    const shopId = code === 'GHN' ? text(mapping['shop_id']) : undefined;
    if (code === 'GHN' && shopId !== decrypted['shopId'])
      return fail('SHOP_ID_MISMATCH');
    const partnerCode =
      code === 'GHTK' && typeof decrypted['partnerCode'] === 'string'
        ? decrypted['partnerCode']
        : undefined;
    return {
      carrier: code as 'GHN' | 'GHTK' | 'VIETTEL_POST',
      environment: row.environment,
      baseUrl: await this.endpoints.resolveBaseUrl(code, environment),
      apiToken,
      shopId,
      ...(partnerCode ? { partnerCode } : {}),
      pickupMapping: mapping,
    };
  }
  /**
   * Two-level (province + ward) names come from the seeded AdminDivision catalogue.
   * DISPATCH_ADDRESS_MAPPING_JSON stays only as an explicit override, e.g. a legacy
   * three-level address that needs a carrier-specific district name.
   */
  async address(
    context: OrcaSystemRlsContext,
    provinceCode: string,
    wardCode: string,
    districtCode: string | null,
  ) {
    let raw: unknown;
    try {
      raw = JSON.parse(
        this.config.get<string>('DISPATCH_ADDRESS_MAPPING_JSON') ?? '{}',
      );
    } catch {
      return fail('ADDRESS_MAPPING_REQUIRED');
    }
    const override = object(raw)[`${provinceCode}:${wardCode}`];
    if (override !== undefined) {
      const entry = object(override);
      if (typeof entry['newAddress'] !== 'boolean')
        return fail('ADDRESS_MAPPING_REQUIRED');
      const newAddress = entry['newAddress'];
      if (!newAddress && entry['districtCode'] !== districtCode)
        return fail('ADDRESS_MAPPING_REQUIRED');
      return {
        province: text(entry['provinceName']),
        ward: text(entry['wardName']),
        district: newAddress ? undefined : text(entry['districtName']),
        newAddress,
      };
    }
    // A district code means a legacy address; the two-level catalogue cannot name it.
    if (districtCode !== null) return fail('ADDRESS_MAPPING_REQUIRED');
    const rows = await this.db.withOrcaContext(this.scope(context), (tx) =>
      tx.adminDivision.findMany({
        where: { code: { in: [provinceCode, wardCode] } },
        select: { code: true, name: true, type: true, parentCode: true },
      }),
    );
    const province = rows.find(
      (r) => r.code === provinceCode && r.type === 'PROVINCE',
    );
    const ward = rows.find(
      (r) =>
        r.code === wardCode &&
        r.type === 'WARD' &&
        r.parentCode === provinceCode,
    );
    if (!province || !ward) return fail('ADDRESS_MAPPING_REQUIRED');
    return {
      province: text(province.name),
      ward: text(ward.name),
      district: undefined,
      newAddress: true as const,
    };
  }
}
