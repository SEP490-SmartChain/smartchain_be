import type { OrcaDatabaseContext } from '@smartchain/db';

import type {
  BulkBinsDto,
  CreateBinDto,
  CreateZoneDto,
  LayoutListDto,
  UpdateBinDto,
  UpdateZoneDto,
} from '../dto/warehouse-layout.dto';
import type {
  LayoutPage,
  WarehouseBin,
  WarehouseZone,
} from '../domain/warehouse-layout.types';

export abstract class WarehouseLayoutRepository {
  abstract listZones(
    context: OrcaDatabaseContext,
    warehouseId: string,
    query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseZone>>;
  abstract createZone(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: CreateZoneDto,
  ): Promise<WarehouseZone>;
  abstract updateZone(
    context: OrcaDatabaseContext,
    warehouseId: string,
    id: string,
    dto: UpdateZoneDto,
  ): Promise<WarehouseZone>;
  abstract listBins(
    context: OrcaDatabaseContext,
    warehouseId: string,
    query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseBin>>;
  abstract createBin(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: CreateBinDto,
  ): Promise<WarehouseBin>;
  abstract bulkBins(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: BulkBinsDto,
  ): Promise<readonly WarehouseBin[]>;
  abstract updateBin(
    context: OrcaDatabaseContext,
    warehouseId: string,
    id: string,
    dto: UpdateBinDto,
  ): Promise<WarehouseBin>;
}
