import type { OrcaDatabaseContext } from '@smartchain/db';

import type {
  WarehouseOutstanding,
  WarehouseDowntime,
  ScheduleDowntimeCommand,
  CreateWarehouseCommand,
  SetWarehouseStatusCommand,
  UpdateWarehouseCommand,
  Warehouse,
  WarehouseListFilter,
  WarehousePage,
  WarehouseCalendar,
} from '../domain/warehouse.types';

export abstract class WarehouseRepository {
  abstract calendar(
    context: OrcaDatabaseContext,
    id: string,
    at: Date,
  ): Promise<WarehouseCalendar>;
  abstract outstanding(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<WarehouseOutstanding>;
  abstract downtime(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<readonly WarehouseDowntime[]>;
  abstract schedule(
    context: OrcaDatabaseContext,
    id: string,
    command: ScheduleDowntimeCommand,
  ): Promise<WarehouseDowntime>;
  abstract create(
    context: OrcaDatabaseContext,
    command: CreateWarehouseCommand,
  ): Promise<Warehouse>;
  abstract list(
    context: OrcaDatabaseContext,
    filter: WarehouseListFilter,
  ): Promise<WarehousePage>;
  abstract findById(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<Warehouse | null>;
  abstract update(
    context: OrcaDatabaseContext,
    command: UpdateWarehouseCommand,
  ): Promise<Warehouse | null>;
  abstract setStatus(
    context: OrcaDatabaseContext,
    command: SetWarehouseStatusCommand,
  ): Promise<Warehouse | null>;
}
