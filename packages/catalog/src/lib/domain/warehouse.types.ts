export const WAREHOUSE_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export type WarehouseStatus = (typeof WAREHOUSE_STATUSES)[number];

export interface Warehouse {
  readonly id: string;
  readonly region: string;
  readonly timeZone: string;
  readonly cutoffMinute: number;
  readonly operatingStartMinute: number;
  readonly operatingEndMinute: number;
  readonly version: number;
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
  readonly region?: 'NORTH' | 'CENTRAL' | 'SOUTH';
  readonly timeZone?: string;
  readonly cutoffMinute?: number;
  readonly operatingStartMinute?: number;
  readonly operatingEndMinute?: number;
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
  readonly workingDays?: number[];
  readonly closedDates?: string[];
  readonly expectedVersion: number;
  readonly timeZone?: string;
  readonly cutoffMinute?: number;
  readonly operatingStartMinute?: number;
  readonly operatingEndMinute?: number;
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
  readonly expectedVersion: number;
  readonly reason: string;
  readonly id: string;

  readonly status: WarehouseStatus;
}

export interface WarehouseListFilter {
  readonly limit: number;
  readonly cursor?: string;
  readonly status?: WarehouseStatus;
  readonly search?: string;
}

export interface WarehouseOutstanding {
  readonly stockUnits: number;
  readonly openTasks: number;
  readonly openWaves: number;
}
export interface WarehouseDowntime {
  readonly id: string;
  readonly warehouseId: string;
  readonly startAt: Date;
  readonly endAt: Date;
  readonly reason: string;
  readonly operationKey: string | null;
}
export interface ScheduleDowntimeCommand {
  readonly startAt: Date;
  readonly endAt: Date;
  readonly reason: string;
  readonly operationKey: string;
  readonly expectedVersion: number;
}

export interface WarehouseCalendar {
  readonly warehouseId: string;
  readonly version: number;
  readonly workingDays: number[];
  readonly closedDates: string[];
  readonly timeZone: string;
  readonly operatingStartMinute: number;
  readonly operatingEndMinute: number;
  readonly cutoffMinute: number;
  readonly dailyCapacity: number;
  readonly checkedAt: string;
  readonly localDate: string;
  readonly localMinute: number;
  readonly intakeEligible: boolean;
  readonly allocationEligible: boolean;
  readonly sameDayHandoverEligible: boolean;
  readonly capacityUsed: number;
  readonly capacityRemaining: number;
  readonly reasons: string[];
}
