import { Injectable } from '@nestjs/common';
import type { OrcaDatabaseContext } from '@smartchain/db';
import type {
  Warehouse,
  WarehousePage,
  ScheduleDowntimeCommand,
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
  outstanding(context: OrcaDatabaseContext, id: string) {
    return this.repository.outstanding(context, id);
  }
  downtime(context: OrcaDatabaseContext, id: string) {
    return this.repository.downtime(context, id);
  }
  schedule(
    context: OrcaDatabaseContext,
    id: string,
    dto: ScheduleDowntimeCommand,
  ) {
    return this.repository.schedule(context, id, dto);
  }
  constructor(private readonly repository: WarehouseRepository) {}

  async create(
    context: OrcaDatabaseContext,
    dto: CreateWarehouseDto,
  ): Promise<Warehouse> {
    return this.repository.create(context, dto);
  }

  async list(
    context: OrcaDatabaseContext,
    query: WarehouseListQueryDto,
  ): Promise<WarehousePage> {
    return this.repository.list(context, query);
  }

  async update(
    context: OrcaDatabaseContext,
    id: string,
    dto: UpdateWarehouseDto,
  ): Promise<Warehouse> {
    const result = await this.repository.update(context, { id, ...dto });
    if (!result) throw warehouseNotFound();
    return result;
  }

  async setStatus(
    context: OrcaDatabaseContext,
    id: string,
    dto: SetWarehouseStatusDto,
  ): Promise<Warehouse> {
    const result = await this.repository.setStatus(context, {
      id,
      ...dto,
    });
    if (!result) throw warehouseNotFound();
    return result;
  }
}
