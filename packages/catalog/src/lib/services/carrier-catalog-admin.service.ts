import { Injectable, Logger } from '@nestjs/common';
import type { OrcaPlatformRlsContext } from '@smartchain/db';
import type { CursorPaginatedData } from '@smartchain/shared';

import { carrierCatalogErrors } from '../domain/catalog.errors';
import type {
  CarrierZoneCodeResponseDto,
  CarrierZoneListQueryDto,
  CarrierZoneResponseDto,
  CreateCarrierDto,
  CreateCarrierServiceDto,
  CreateCarrierZoneDto,
  UpdateCarrierDto,
  UpdateCarrierServiceDto,
  UpdateCarrierZoneDto,
} from '../dto/carrier-catalog-write.dto';
import type {
  CarrierDetailResponseDto,
  CarrierServiceDto,
} from '../dto/carrier-response.dto';
import { CarrierCatalogWriteRepository } from '../repositories/carrier-catalog-write.repository';
import { CarrierManagementService } from './carrier-management.service';

type AuditAction =
  | 'carrier.created'
  | 'carrier.updated'
  | 'carrier_service.created'
  | 'carrier_service.updated'
  | 'carrier_zone.created'
  | 'carrier_zone.updated'
  | 'carrier_zone.deleted';

/** Admin use cases for the carrier catalogue; no adapter or credential is created here. */
@Injectable()
export class CarrierCatalogAdminService {
  private readonly auditLogger = new Logger('AuditLog');

  constructor(
    private readonly repository: CarrierCatalogWriteRepository,
    private readonly carriers: CarrierManagementService,
  ) {}

  private audit(
    context: OrcaPlatformRlsContext,
    action: AuditAction,
    entityId: string,
    before: unknown,
    after: unknown,
  ): void {
    this.auditLogger.log({
      audit: true,
      actor_scope: 'PLATFORM',
      user_id: context.platformUserId,
      action,
      entity_type: action.split('.')[0],
      entity_id: entityId,
      before,
      after,
      created_at: new Date().toISOString(),
    });
  }

  private requireChange(input: object, ...ignored: string[]): void {
    const changed = Object.entries(input).some(
      ([key, value]) => !ignored.includes(key) && value !== undefined,
    );
    if (!changed) throw carrierCatalogErrors.emptyUpdate();
  }

  async createCarrier(
    context: OrcaPlatformRlsContext,
    dto: CreateCarrierDto,
  ): Promise<CarrierDetailResponseDto> {
    const created = await this.repository.createCarrier(context, dto);
    this.audit(context, 'carrier.created', created.id, null, created);
    return this.carriers.getCarrierById(created.id);
  }

  async updateCarrier(
    context: OrcaPlatformRlsContext,
    id: string,
    dto: UpdateCarrierDto,
  ): Promise<CarrierDetailResponseDto> {
    this.requireChange(dto, 'expectedUpdatedAt');
    const { before, after } = await this.repository.updateCarrier(
      context,
      id,
      dto,
    );
    this.audit(context, 'carrier.updated', id, before, after);
    return this.carriers.getCarrierById(id);
  }

  async createService(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    dto: CreateCarrierServiceDto,
  ): Promise<CarrierServiceDto> {
    const created = await this.repository.createService(
      context,
      carrierId,
      dto,
    );
    this.audit(context, 'carrier_service.created', created.id, null, created);
    return created;
  }

  async updateService(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    serviceId: string,
    dto: UpdateCarrierServiceDto,
  ): Promise<CarrierServiceDto> {
    this.requireChange(dto, 'expectedUpdatedAt');
    const { before, after } = await this.repository.updateService(
      context,
      carrierId,
      serviceId,
      dto,
    );
    this.audit(context, 'carrier_service.updated', serviceId, before, after);
    return after;
  }

  listZones(
    carrierId: string,
    query: CarrierZoneListQueryDto,
  ): Promise<CursorPaginatedData<CarrierZoneResponseDto>> {
    return this.repository.listZones(carrierId, query);
  }

  listZoneCodes(carrierId: string): Promise<CarrierZoneCodeResponseDto[]> {
    return this.repository.listZoneCodes(carrierId);
  }

  async createZone(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    dto: CreateCarrierZoneDto,
  ): Promise<CarrierZoneResponseDto> {
    const created = await this.repository.createZone(context, carrierId, dto);
    this.audit(context, 'carrier_zone.created', created.id, null, created);
    return created;
  }

  async updateZone(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    zoneId: string,
    dto: UpdateCarrierZoneDto,
  ): Promise<CarrierZoneResponseDto> {
    this.requireChange(dto, 'expectedUpdatedAt');
    const { before, after } = await this.repository.updateZone(
      context,
      carrierId,
      zoneId,
      dto,
    );
    this.audit(context, 'carrier_zone.updated', zoneId, before, after);
    return after;
  }

  async deleteZone(
    context: OrcaPlatformRlsContext,
    carrierId: string,
    zoneId: string,
  ): Promise<null> {
    const { before } = await this.repository.deleteZone(
      context,
      carrierId,
      zoneId,
    );
    this.audit(context, 'carrier_zone.deleted', zoneId, before, null);
    return null;
  }
}
