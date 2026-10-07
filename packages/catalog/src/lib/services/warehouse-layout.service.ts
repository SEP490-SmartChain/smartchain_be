import { Injectable } from '@nestjs/common';

import type { OrcaDatabaseContext } from '@smartchain/db';

import type {
  LayoutPage,
  WarehouseBin,
  WarehouseZone,
} from '../domain/warehouse-layout.types';
import type {
  BulkBinsDto,
  CreateBinDto,
  CreateZoneDto,
  LayoutListDto,
  UpdateBinDto,
  UpdateZoneDto,
} from '../dto/warehouse-layout.dto';
import { WarehouseLayoutRepository } from '../repositories/warehouse-layout.repository';

@Injectable()
export class WarehouseLayoutService {
  constructor(private readonly repository: WarehouseLayoutRepository) {}
  listZones(
    context: OrcaDatabaseContext,
    warehouseId: string,
    query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseZone>> {
    return this.repository.listZones(context, warehouseId, query);
  }
  createZone(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: CreateZoneDto,
  ): Promise<WarehouseZone> {
    return this.repository.createZone(context, warehouseId, dto);
  }
  updateZone(
    context: OrcaDatabaseContext,
    warehouseId: string,
    id: string,
    dto: UpdateZoneDto,
  ): Promise<WarehouseZone> {
    return this.repository.updateZone(context, warehouseId, id, dto);
  }
  listBins(
    context: OrcaDatabaseContext,
    warehouseId: string,
    query: LayoutListDto,
  ): Promise<LayoutPage<WarehouseBin>> {
    return this.repository.listBins(context, warehouseId, query);
  }
  createBin(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: CreateBinDto,
  ): Promise<WarehouseBin> {
    return this.repository.createBin(context, warehouseId, dto);
  }
  bulkBins(
    context: OrcaDatabaseContext,
    warehouseId: string,
    dto: BulkBinsDto,
  ): Promise<readonly WarehouseBin[]> {
    return this.repository.bulkBins(context, warehouseId, dto);
  }
  updateBin(
    context: OrcaDatabaseContext,
    warehouseId: string,
    id: string,
    dto: UpdateBinDto,
  ): Promise<WarehouseBin> {
    return this.repository.updateBin(context, warehouseId, id, dto);
  }
}
