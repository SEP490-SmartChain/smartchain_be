import type { OrcaRlsContext } from '@smartchain/db';

import type {
  CreateWarehouseCommand,
  SetWarehouseStatusCommand,
  UpdateWarehouseCommand,
  Warehouse,
  WarehouseListFilter,
  WarehousePage,
} from '../domain/warehouse.types';

export abstract class WarehouseRepository {
  abstract create(
    command: CreateWarehouseCommand,
    context: OrcaRlsContext,
  ): Promise<Warehouse>;
  abstract list(
    tenantId: string,
    filter: WarehouseListFilter,
    context: OrcaRlsContext,
  ): Promise<WarehousePage>;
  abstract findById(
    tenantId: string,
    id: string,
    context: OrcaRlsContext,
  ): Promise<Warehouse | null>;
  abstract update(
    command: UpdateWarehouseCommand,
    context: OrcaRlsContext,
  ): Promise<Warehouse | null>;
  abstract setStatus(
    command: SetWarehouseStatusCommand,
    context: OrcaRlsContext,
  ): Promise<Warehouse | null>;
}
