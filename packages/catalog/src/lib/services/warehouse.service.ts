import { Injectable } from '@nestjs/common';
import type { OrcaRlsContext } from '@smartchain/db';

import type {
  CreateWarehouseCommand,
  SetWarehouseStatusCommand,
  UpdateWarehouseCommand,
  Warehouse,
  WarehousePage,
} from '../domain/warehouse.types';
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

  async create(
    tenantId: string | null,
    dto: CreateWarehouseDto,
    context: OrcaRlsContext,
  ): Promise<Warehouse> {
    const cmd: CreateWarehouseCommand = { tenantId, ...dto };
    return this.repository.create(cmd, context);
  }

  async list(
    tenantId: string,
    query: WarehouseListQueryDto,
    context: OrcaRlsContext,
  ): Promise<WarehousePage> {
    return this.repository.list(tenantId, query, context);
  }

  async update(
    tenantId: string | null,
    id: string,
    dto: UpdateWarehouseDto,
    context: OrcaRlsContext,
  ): Promise<Warehouse> {
    const cmd: UpdateWarehouseCommand = { tenantId, id, ...dto };
    const result = await this.repository.update(cmd, context);
    if (!result) throw warehouseNotFound();
    return result;
  }

  async setStatus(
    tenantId: string | null,
    id: string,
    dto: SetWarehouseStatusDto,
    context: OrcaRlsContext,
  ): Promise<Warehouse> {
    const cmd: SetWarehouseStatusCommand = {
      tenantId,
      id,
      status: dto.status,
    };
    const result = await this.repository.setStatus(cmd, context);
    if (!result) throw warehouseNotFound();
    return result;
  }
}
