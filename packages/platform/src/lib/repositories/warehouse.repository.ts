import type {
  CreateWarehouseCommand,
  SetWarehouseStatusCommand,
  UpdateWarehouseCommand,
  Warehouse,
  WarehouseListFilter,
  WarehousePage,
} from '../domain/warehouse.types';

export abstract class WarehouseRepository {
  abstract create(command: CreateWarehouseCommand): Promise<Warehouse>;
  abstract list(
    tenantId: string,
    filter: WarehouseListFilter,
  ): Promise<WarehousePage>;
  abstract findById(tenantId: string, id: string): Promise<Warehouse | null>;
  abstract update(command: UpdateWarehouseCommand): Promise<Warehouse | null>;
  abstract setStatus(
    command: SetWarehouseStatusCommand,
  ): Promise<Warehouse | null>;
}
