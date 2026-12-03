export interface InventoryDetailQuery {
  readonly limit: number;
  readonly cursor?: string;
  readonly search?: string;
  readonly warehouseId?: string;
  readonly tenantId?: string;
  readonly lotCode?: string;
  readonly binCode?: string;
  readonly expiresAfter?: string;
  readonly expiresBefore?: string;
  readonly movementType?: string;
  readonly from?: string;
  readonly to?: string;
  readonly stockState?: string;
  readonly lotStatus?: string;
}
export interface InventoryWarehouseShop {
  readonly id: string;
  readonly name: string;
}
export interface InventoryPosition {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly sku: string;
  readonly productName: string;
  readonly warehouseCode: string;
  readonly lotCode: string | null;
  readonly binCode: string | null;
  readonly expiresOn: string | null;
  readonly lotStatus: string | null;
  readonly stockState: string;
  readonly positionKind: string;
  readonly onHandQty: number;
  readonly reservedQty: number;
  readonly availableQty: number;
  readonly eligibilityReason: string;
}
export interface InventoryMovement {
  readonly id: string;
  readonly tenantId: string;
  readonly tenantName: string;
  readonly sku: string;
  readonly warehouseCode: string;
  readonly lotCode: string | null;
  readonly binCode: string | null;
  readonly type: string;
  readonly onHandDelta: number;
  readonly reservedDelta: number;
  readonly onHandAfter: number;
  readonly reservedAfter: number;
  readonly refType: string;
  readonly refId: string;
  readonly actorReference: string;
  readonly createdAt: Date;
}
