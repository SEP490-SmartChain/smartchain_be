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
import { AdminDivisionService } from './admin-division.service';
import { ApplicationError } from '@smartchain/shared';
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
  constructor(
    private readonly repository: WarehouseRepository,
    private readonly divisions: AdminDivisionService,
  ) {}

  async create(
    context: OrcaDatabaseContext,
    dto: CreateWarehouseDto,
  ): Promise<Warehouse> {
    await this.divisions.assertAddress(context, dto.provinceCode, dto.wardCode);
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
    // Hours/contact-only PATCH leaves a legacy address untouched; an address edit must
    // carry a complete, valid province + ward pair.
    if (dto.provinceCode !== undefined || dto.wardCode !== undefined) {
      if (dto.provinceCode === undefined || dto.wardCode === undefined)
        throw new ApplicationError({
          category: 'VALIDATION',
          code: 'WAREHOUSE.INVALID_ADDRESS_DIVISION',
          message: 'Province and ward must be changed together.',
          messageKey: 'warehouse.invalidAddressDivision',
        });
      await this.divisions.assertAddress(
        context,
        dto.provinceCode,
        dto.wardCode,
      );
    }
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
