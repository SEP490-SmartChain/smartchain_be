import { Injectable, Logger } from '@nestjs/common';
import { CarrierCredentialStatus } from '@prisma/client';

import { CatalogClock } from '../adapters/catalog-clock';
import { CredentialCrypto } from '../adapters/credential-crypto';
import {
  carrierAlreadyConfigured,
  carrierApiTokenRequired,
  carrierCredentialNotFound,
  carrierNotFound,
  carrierPingVerificationFailed,
  carrierShopIdRequired,
} from '../domain/carrier-credential.errors';
import type {
  CarrierCredentialResponseDto,
  CarrierSummaryDto,
  CreateCarrierCredentialDto,
  ListCarrierCredentialsQueryDto,
  PingTestResultDto,
  UpdateCarrierCredentialDto,
} from '../dto/carrier-credential.dto';
import {
  CarrierCredentialRepository,
  type CarrierCredentialRecord,
} from '../ports/carrier-credential.repository';
import { CarrierPingService } from './carrier-ping.service';

@Injectable()
export class CarrierCredentialService {
  private readonly logger = new Logger(CarrierCredentialService.name);

  constructor(
    private readonly repository: CarrierCredentialRepository,
    private readonly crypto: CredentialCrypto,
    private readonly pingService: CarrierPingService,
    private readonly clock: CatalogClock,
  ) {}

  /**
   * Task 1-16: Nhập API Key hãng vận chuyển (BUC-16)
   */
  async create(
    tenantId: string,
    dto: CreateCarrierCredentialDto,
  ): Promise<CarrierCredentialResponseDto> {
    const carrier = await this.repository.findActiveCarrier(dto.carrierId);
    if (!carrier) {
      throw carrierNotFound();
    }

    const existing = await this.repository.findByCarrierAndEnv(
      tenantId,
      dto.carrierId,
      dto.environment,
    );
    if (existing) {
      throw carrierAlreadyConfigured(carrier.name, dto.environment);
    }

    const token = dto.credentials.apiToken?.trim();
    if (!token) {
      throw carrierApiTokenRequired();
    }

    if (carrier.code === 'GHN' && !dto.credentials.shopId?.trim()) {
      throw carrierShopIdRequired(carrier.name);
    }

    const credentialsRecord: Record<string, string> = {
      apiToken: token,
      ...(dto.credentials.shopId?.trim()
        ? { shopId: dto.credentials.shopId.trim() }
        : {}),
      ...(dto.credentials.username?.trim()
        ? { username: dto.credentials.username.trim() }
        : {}),
      ...(dto.credentials.password?.trim()
        ? { password: dto.credentials.password.trim() }
        : {}),
      ...(dto.credentials.clientSecret?.trim()
        ? { clientSecret: dto.credentials.clientSecret.trim() }
        : {}),
    };

    // Live ping test verification BEFORE persisting to DB (SRS pg. 73)
    const pingResult = await this.pingService.ping(
      carrier.code,
      credentialsRecord,
      dto.environment,
    );
    if (pingResult.status === CarrierCredentialStatus.FAILED) {
      throw carrierPingVerificationFailed(pingResult.message);
    }

    const encryptedCredentials = this.crypto.encrypt(credentialsRecord);
    const maskedPreview = this.crypto.mask(carrier.code, token);
    const now = this.clock.now();

    const record = await this.repository.create({
      tenantId,
      carrierId: dto.carrierId,
      name: dto.name,
      environment: dto.environment,
      authType: dto.authType,
      encryptedCredentials,
      maskedPreview,
      status: pingResult.status,
      lastPingAt: now,
      lastPingMessage: pingResult.message,
    });

    this.logger.log(
      `Carrier credential created: ${record.id} for carrier: ${carrier.code} (tenant: ${tenantId}, env: ${dto.environment})`,
    );

    return this.toResponseDto(record);
  }

  /**
   * Liệt kê danh sách cấu hình hãng vận chuyển của Tenant
   */
  async findAll(
    tenantId: string,
    query?: ListCarrierCredentialsQueryDto,
  ): Promise<readonly CarrierCredentialResponseDto[]> {
    const records = await this.repository.findAll(tenantId, {
      carrierId: query?.carrierId,
      environment: query?.environment,
      status: query?.status,
    });
    return records.map((record) => this.toResponseDto(record));
  }

  /**
   * Xem chi tiết 1 cấu hình hãng vận chuyển
   */
  async findById(
    tenantId: string,
    id: string,
  ): Promise<CarrierCredentialResponseDto> {
    const record = await this.repository.findById(tenantId, id);
    if (!record) {
      throw carrierCredentialNotFound();
    }
    return this.toResponseDto(record);
  }

  /**
   * Task 1-17: Cập nhật API Key hãng vận chuyển (BUC-17)
   */
  async update(
    tenantId: string,
    id: string,
    dto: UpdateCarrierCredentialDto,
  ): Promise<CarrierCredentialResponseDto> {
    const existing = await this.repository.findById(tenantId, id);
    if (!existing) {
      throw carrierCredentialNotFound();
    }

    // Nếu thay đổi môi trường, kiểm tra xem môi trường mới đã có cấu hình cho hãng này chưa
    const isEnvironmentChanged =
      dto.environment !== undefined && dto.environment !== existing.environment;

    if (isEnvironmentChanged) {
      const conflict = await this.repository.findByCarrierAndEnv(
        tenantId,
        existing.carrierId,
        dto.environment!,
      );
      if (conflict && conflict.id !== id) {
        throw carrierAlreadyConfigured(existing.carrier.name, dto.environment!);
      }
    }

    let encryptedCredentials = undefined;
    let maskedPreview = undefined;
    let status = undefined;
    let lastPingAt = undefined;
    let lastPingMessage = undefined;

    // Nếu người dùng cung cấp credentials mới: mã hóa lại và reset trạng thái về UNVERIFIED
    if (dto.credentials && dto.credentials.apiToken !== undefined) {
      const token = dto.credentials.apiToken.trim();
      if (!token) {
        throw carrierApiTokenRequired();
      }

      const credentialsRecord: Record<string, string> = {
        apiToken: token,
        ...(dto.credentials.shopId?.trim()
          ? { shopId: dto.credentials.shopId.trim() }
          : {}),
        ...(dto.credentials.username?.trim()
          ? { username: dto.credentials.username.trim() }
          : {}),
        ...(dto.credentials.password?.trim()
          ? { password: dto.credentials.password.trim() }
          : {}),
        ...(dto.credentials.clientSecret?.trim()
          ? { clientSecret: dto.credentials.clientSecret.trim() }
          : {}),
      };

      encryptedCredentials = this.crypto.encrypt(credentialsRecord);
      maskedPreview = this.crypto.mask(existing.carrier.code, token);
      status = CarrierCredentialStatus.UNVERIFIED;
      lastPingAt = null;
      lastPingMessage = null;
    } else if (isEnvironmentChanged) {
      // Reset status when environment changes
      status = CarrierCredentialStatus.UNVERIFIED;
      lastPingAt = null;
      lastPingMessage = null;
    }

    const updated = await this.repository.update(tenantId, id, {
      ...(dto.name !== undefined ? { name: dto.name } : {}),
      ...(dto.environment !== undefined
        ? { environment: dto.environment }
        : {}),
      ...(encryptedCredentials !== undefined ? { encryptedCredentials } : {}),
      ...(maskedPreview !== undefined ? { maskedPreview } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(lastPingAt !== undefined ? { lastPingAt } : {}),
      ...(lastPingMessage !== undefined ? { lastPingMessage } : {}),
    });

    this.logger.log(
      `Carrier credential updated: ${id} (tenant: ${tenantId}, resetStatus: ${status !== undefined})`,
    );

    return this.toResponseDto(updated);
  }

  /**
   * Task 1-18: Xóa cấu hình API Key hãng vận chuyển (BUC-18)
   */
  async delete(tenantId: string, id: string): Promise<void> {
    const existing = await this.repository.findById(tenantId, id);
    if (!existing) {
      throw carrierCredentialNotFound();
    }
    await this.repository.softDelete(tenantId, id);
    this.logger.log(
      `Carrier credential soft-deleted: ${id} (tenant: ${tenantId})`,
    );
  }

  /**
   * Task 1-19: Test kết nối API Hãng - Ping Test (BUC-19)
   */
  async pingTest(tenantId: string, id: string): Promise<PingTestResultDto> {
    const record = await this.repository.findById(tenantId, id);
    if (!record) {
      throw carrierCredentialNotFound();
    }

    const credentials = this.crypto.decrypt(record.encryptedCredentials);
    const pingResult = await this.pingService.ping(
      record.carrier.code,
      credentials,
      record.environment,
    );

    const now = this.clock.now();
    await this.repository.updatePingResult(tenantId, id, {
      status: pingResult.status,
      lastPingAt: now,
      lastPingMessage: pingResult.message,
    });

    this.logger.log(
      `Carrier credential ping tested: ${id} (${record.carrier.code}) -> ${pingResult.status} (${pingResult.latencyMs}ms)`,
    );

    return {
      credentialId: id,
      status: pingResult.status,
      latencyMs: pingResult.latencyMs,
      message: pingResult.message,
      testedAt: now,
    };
  }

  async getActiveCarriers(): Promise<readonly CarrierSummaryDto[]> {
    const records = await this.repository.findActiveCarriers();
    return records.map((record) => ({
      id: record.id,
      code: record.code,
      name: record.name,
      logoUrl: record.logoUrl,
    }));
  }

  private toResponseDto(
    record: CarrierCredentialRecord,
  ): CarrierCredentialResponseDto {
    return {
      id: record.id,
      tenantId: record.tenantId,
      carrierId: record.carrierId,
      carrier: {
        id: record.carrier.id,
        code: record.carrier.code,
        name: record.carrier.name,
        logoUrl: record.carrier.logoUrl,
      },
      name: record.name,
      environment: record.environment,
      authType: record.authType,
      maskedPreview: record.maskedPreview,
      status: record.status,
      lastPingAt: record.lastPingAt,
      lastPingMessage: record.lastPingMessage,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
