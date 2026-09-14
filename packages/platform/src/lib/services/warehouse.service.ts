import { Injectable } from '@nestjs/common';
import type { Warehouse, WarehousePage } from '../domain/warehouse.types';
import { warehouseNotFound } from '../domain/warehouse.errors';
import { WarehouseRepository } from '../repositories/warehouse.repository';
import type {
  CreateWarehouseDto,
  SetWarehouseStatusDto,
  UpdateWarehouseDto,
  WarehouseListQueryDto,
} from '../dto/warehouse.dto';

@Injectable()
export class WarehouseService {
  constructor(private readonly repository: WarehouseRepository) {}

  async create(tenantId: string, dto: CreateWarehouseDto): Promise<Warehouse> {
    const tenantId = tenantId;
    return this.repository.create({ tenantId, ...dto });
  }

  async list(
    tenantId: string,
    query: WarehouseListQueryDto,
  ): Promise<WarehousePage> {
    return this.repository.list(tenantId, query);
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateWarehouseDto,
  ): Promise<Warehouse> {
    const tenantId = tenantId;
    const result = await this.repository.update({ tenantId, id, ...dto });
    if (!result) throw warehouseNotFound();
    return result;
  }

  async setStatus(
    tenantId: string,
    id: string,
    dto: SetWarehouseStatusDto,
  ): Promise<Warehouse> {
    const tenantId = tenantId;
    const result = await this.repository.setStatus({
      tenantId,
      id,
      status: dto.status,
    });
    if (!result) throw warehouseNotFound();
    return result;
  }
}
