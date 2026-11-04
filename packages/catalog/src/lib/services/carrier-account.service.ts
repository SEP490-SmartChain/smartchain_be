import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, DeploymentEnvironment } from '@prisma/client';
import type { OrcaPlatformRlsContext } from '@orca/db';
import { CredentialCrypto } from '../adapters/credential-crypto';
import type {
  CarrierAccountCredentialsDto,
  CarrierAccountListQueryDto,
  CreateCarrierAccountDto,
  UpdateCarrierAccountDto,
  CarrierAccountView,
  CarrierAccountPage,
  CarrierAccountWarehousePage,
  CarrierAccountTestResponseDto,
} from '../dto/carrier-account.dto';
import {
  accountError,
  PrismaCarrierAccountRepository,
} from '../repositories/prisma-carrier-account.repository';
import { CarrierPingService } from './carrier-ping.service';
import { configuredCarrierEnvironment } from '../config/carrier-endpoint.config';

@Injectable()
export class CarrierAccountService {
  private readonly auditLogger = new Logger('AuditLog');
  private audit(
    context: OrcaPlatformRlsContext,
    action: string,
    account: { id: string; status: string },
  ): void {
    this.auditLogger.log({
      audit: true,
      actor_scope: 'PLATFORM',
      user_id: context.platformUserId,
      action,
      entity_type: 'CarrierAccount',
      entity_id: account.id,
      status: account.status,
      created_at: new Date().toISOString(),
    });
  }
  constructor(
    private readonly repository: PrismaCarrierAccountRepository,
    private readonly crypto: CredentialCrypto,
    private readonly ping: CarrierPingService,
    private readonly config: ConfigService,
  ) {}

  list(
    context: OrcaPlatformRlsContext,
    query: CarrierAccountListQueryDto,
  ): Promise<CarrierAccountPage> {
    return this.repository.list(context, query);
  }
  warehouses(
    context: OrcaPlatformRlsContext,
    query: CarrierAccountListQueryDto,
  ): Promise<CarrierAccountWarehousePage> {
    return this.repository.warehouses(context, query);
  }

  private mapping(
    code: string,
    input: Record<string, string>,
    credentials: Readonly<Record<string, unknown>>,
  ) {
    if (code === 'VIETTEL_POST' && Object.keys(input).length === 0) return {};
    if (
      code === 'GHTK' &&
      Object.keys(input).length === 1 &&
      /^[0-9]{1,50}$/.test(input['pick_address_id'] ?? '')
    ) {
      return { pick_address_id: input['pick_address_id'] ?? '' };
    }
    const fields =
      code === 'GHN'
        ? ['shop_id']
        : code === 'GHTK'
          ? [
              'pick_name',
              'pick_tel',
              'pick_address',
              'pick_province',
              'pick_district',
              'pick_ward',
            ]
          : [];
    if (
      !fields.length ||
      Object.keys(input).length !== fields.length ||
      fields.some(
        (key) =>
          typeof input[key] !== 'string' ||
          !input[key].trim() ||
          input[key].length > 200,
      ) ||
      Object.keys(input).some((key) => !fields.includes(key))
    )
      throw accountError('VALIDATION', 'INVALID_PICKUP_MAPPING');
    if (
      code === 'GHN' &&
      (!/^[A-Za-z0-9_-]{1,50}$/.test(input['shop_id'] ?? '') ||
        input['shop_id'] !== credentials['shopId'])
    )
      throw accountError('VALIDATION', 'SHOP_ID_MISMATCH');
    if (
      code === 'GHTK' &&
      !/^(?:\+84|0)[0-9]{9,10}$/.test(input['pick_tel'] ?? '')
    )
      throw accountError('VALIDATION', 'INVALID_PICKUP_PHONE');
    return Object.fromEntries(
      fields.map((key) => [key, (input[key] ?? '').trim()]),
    );
  }

  private credentials(
    code: string,
    input: CarrierAccountCredentialsDto,
  ): { apiToken: string; shopId?: string; partnerCode?: string } {
    const token = input.apiToken.trim();
    if (
      token.length < 4 ||
      token.length > 500 ||
      (code === 'GHN' && !/^[A-Za-z0-9_-]{1,50}$/.test(input.shopId ?? ''))
    )
      throw accountError('VALIDATION', 'INVALID_CREDENTIALS');
    return {
      apiToken: token,
      ...(input.shopId ? { shopId: input.shopId } : {}),
      ...(code === 'GHTK' && input.partnerCode
        ? { partnerCode: input.partnerCode }
        : {}),
    };
  }

  async create(
    context: OrcaPlatformRlsContext,
    dto: CreateCarrierAccountDto,
  ): Promise<CarrierAccountView> {
    const carrier = await this.repository.references(
      context,
      dto.warehouseId,
      dto.carrierId,
    );
    const credentials = this.credentials(carrier.code, dto.credentials);
    const pickupMapping = this.mapping(
      carrier.code,
      dto.pickupMapping,
      credentials,
    );
    const environment = configuredCarrierEnvironment(
      this.config.get<string>('CARRIER_ENVIRONMENT'),
    );
    await this.verifyPickup(
      carrier.code,
      pickupMapping,
      credentials,
      environment,
    );
    const result = await this.ping.ping(carrier.code, credentials, environment);
    if (result.status !== 'CONNECTED')
      throw accountError('BUSINESS_RULE', 'PING_FAILED');
    const encryptedCredentials = this.crypto.encrypt(credentials);
    const account = await this.repository.create(context, {
      warehouseId: dto.warehouseId,
      carrierId: dto.carrierId,
      environment,
      authType: 'API_TOKEN',
      encryptedCredentials: { ...encryptedCredentials },
      maskedPreview: this.crypto.mask(carrier.code, credentials['apiToken']),
      pickupMapping,
      status: 'CONNECTED',
      lastHealthAt: new Date(),
      keyVersion: this.config.getOrThrow<string>(
        'CREDENTIAL_ENCRYPTION_KEY_VERSION',
      ),
    });
    this.audit(context, 'carrier_account.created', account);
    return account;
  }

  async update(
    context: OrcaPlatformRlsContext,
    id: string,
    dto: UpdateCarrierAccountDto,
  ): Promise<CarrierAccountView> {
    if (!dto.credentials && !dto.pickupMapping)
      throw accountError('VALIDATION', 'EMPTY_UPDATE');
    const account = await this.repository.read(context, id);
    const credentials = dto.credentials
      ? this.credentials(account.orcaCarrier.code, dto.credentials)
      : this.crypto.decrypt(account.encryptedCredentials);
    const mapping = this.mapping(
      account.orcaCarrier.code,
      dto.pickupMapping ?? (account.pickupMapping as Record<string, string>),
      credentials,
    );
    const data: Prisma.CarrierAccountUpdateManyMutationInput = {
      pickupMapping: mapping,
    };
    await this.verifyPickup(
      account.orcaCarrier.code,
      mapping,
      credentials,
      account.environment,
    );
    if (dto.credentials) {
      const result = await this.ping.ping(
        account.orcaCarrier.code,
        credentials,
        account.environment,
      );
      if (result.status !== 'CONNECTED')
        throw accountError('BUSINESS_RULE', 'PING_FAILED');
      data.encryptedCredentials = {
        ...this.crypto.encrypt(
          this.credentials(account.orcaCarrier.code, dto.credentials),
        ),
      };
      data.maskedPreview = this.crypto.mask(
        account.orcaCarrier.code,
        dto.credentials.apiToken.trim(),
      );
      data.keyVersion = this.config.getOrThrow<string>(
        'CREDENTIAL_ENCRYPTION_KEY_VERSION',
      );
      data.status = 'CONNECTED';
      data.lastHealthAt = new Date();
    }
    const updated = await this.repository.update(
      context,
      id,
      account.updatedAt,
      data,
    );
    this.audit(context, 'carrier_account.updated', updated);
    return updated;
  }

  private async verifyPickup(
    code: string,
    mapping: Record<string, string>,
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
  ): Promise<void> {
    if (code !== 'GHTK' || !mapping['pick_address_id']) return;
    try {
      await this.ping.verifyGhtkPickup(
        credentials,
        environment,
        mapping['pick_address_id'],
      );
    } catch {
      throw accountError('BUSINESS_RULE', 'INVALID_PICKUP_MAPPING');
    }
  }

  async test(
    context: OrcaPlatformRlsContext,
    id: string,
  ): Promise<CarrierAccountTestResponseDto> {
    const account = await this.repository.read(context, id);
    const result = await this.ping.ping(
      account.orcaCarrier.code,
      this.crypto.decrypt(account.encryptedCredentials),
      account.environment,
    );
    const status =
      result.status === 'CONNECTED'
        ? ('CONNECTED' as const)
        : ('FAILED' as const);
    await this.repository.update(context, id, account.updatedAt, {
      status,
      lastHealthAt: new Date(),
    });
    this.audit(context, 'carrier_account.tested', { id, status });
    return { id, status, latencyMs: result.latencyMs };
  }

  async revoke(
    context: OrcaPlatformRlsContext,
    id: string,
  ): Promise<CarrierAccountView> {
    const account = await this.repository.read(context, id);
    const updated = await this.repository.update(
      context,
      id,
      account.updatedAt,
      {
        status: 'REVOKED',
      },
    );
    this.audit(context, 'carrier_account.revoked', updated);
    return updated;
  }
}
