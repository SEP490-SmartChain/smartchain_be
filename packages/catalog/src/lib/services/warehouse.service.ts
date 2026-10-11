import { Injectable } from '@nestjs/common';
import type { UpdateWarehouseCalendarDto } from '../dto/warehouse-calendar.dto';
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
  calendar(context: OrcaDatabaseContext, id: string, at = new Date()) {
    return this.repository.calendar(context, id, at);
  }
  async updateCalendar(
    context: OrcaDatabaseContext,
    id: string,
    dto: UpdateWarehouseCalendarDto,
  ) {
    const updated = await this.repository.update(context, { id, ...dto });
    if (!updated) throw warehouseNotFound();
    return this.repository.calendar(context, id, new Date());
  }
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
