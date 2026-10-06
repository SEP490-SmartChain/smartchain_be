export const WAREHOUSE_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type WarehouseStatus = (typeof WAREHOUSE_STATUSES)[number];

export interface Warehouse {
  readonly id: string;
  /** Null for an ORCA-owned warehouse; legacy warehouses retain their Seller. */
  readonly tenantId: string | null;
  readonly code: string;
  readonly name: string;
  readonly address: string;
  readonly provinceCode: string;
  readonly districtCode: string | null;
  readonly wardCode: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly dailyCapacity: number;
  readonly priority: number;
  readonly status: WarehouseStatus;
  readonly contactName: string | null;
  readonly contactPhone: string | null;
  readonly contactEmail: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface WarehousePage {
  readonly items: readonly Warehouse[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

export interface CreateWarehouseCommand {
  readonly tenantId: string | null;
  readonly code: string;
  readonly name: string;
  readonly address: string;
  readonly provinceCode: string;
  readonly districtCode?: string | null;
  readonly wardCode: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly dailyCapacity: number;
  readonly priority?: number;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly contactEmail?: string | null;
}

export interface UpdateWarehouseCommand {
  readonly tenantId: string | null;
  readonly id: string;
  readonly name?: string;
  readonly address?: string;
  readonly provinceCode?: string;
  readonly districtCode?: string | null;
  readonly wardCode?: string;
  /**  lat/lng must be updated with address to avoid stale GPS data (SRS p.70-71) */
  readonly latitude?: number;
  readonly longitude?: number;
  readonly dailyCapacity?: number;
  readonly contactName?: string | null;
  readonly contactPhone?: string | null;
  readonly contactEmail?: string | null;
}

export interface SetWarehouseStatusCommand {
  readonly tenantId: string | null;
  readonly id: string;
  readonly status: WarehouseStatus;
}

export interface WarehouseListFilter {
  readonly limit: number;
  readonly cursor?: string;
  readonly status?: WarehouseStatus;
  readonly search?: string;
}
