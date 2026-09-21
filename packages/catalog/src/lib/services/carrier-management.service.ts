import { Injectable } from '@nestjs/common';
import type { CursorPaginatedData } from '@smartchain/shared';

import { carrierNotFound } from '../domain/catalog.errors';
import type { CarrierListQueryDto } from '../dto/carrier-query.dto';
import type {
  CarrierDetailResponseDto,
  CarrierSummaryResponseDto,
} from '../dto/carrier-response.dto';
import { CarrierManagementRepository } from '../repositories/carrier-management.repository';

@Injectable()
export class CarrierManagementService {
  constructor(private readonly repository: CarrierManagementRepository) {}

  async listCarriers(
    query: CarrierListQueryDto,
  ): Promise<CursorPaginatedData<CarrierSummaryResponseDto>> {
    return this.repository.findPaginatedCarriers(query);
  }

  async getCarrierById(id: string): Promise<CarrierDetailResponseDto> {
    const carrier = await this.repository.findCarrierById(id);
    if (!carrier) {
      throw carrierNotFound(id);
    }
    return carrier;
  }

  async setCarrierHealth(
    carrierId: string,
    health: {
      status: 'HEALTHY' | 'DEGRADED' | 'DOWN';
      latencyMs?: number;
      lastCheck?: string;
    },
    ttlSeconds?: number,
  ): Promise<void> {
    await this.repository.setCarrierHealth(carrierId, health, ttlSeconds);
  }
}
