import type { CursorPaginatedData } from '../dto/index';

export interface RoutingTargetOption {
  readonly id: string;
  readonly name: string;
}
export type RoutingTargetKind = 'WAREHOUSE' | 'CARRIER_SERVICE';

/** Catalog-owned projections used to validate policy references, never carrier credentials. */
export abstract class RoutingTargetDirectory {
  abstract list(input: {
    readonly platformUserId: string;
    readonly kind: RoutingTargetKind;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<CursorPaginatedData<RoutingTargetOption>>;
  abstract verify(input: {
    readonly platformUserId: string;
    readonly warehouseId: string | null;
    readonly referencedWarehouseIds: readonly string[];
    readonly carrierServiceIds: readonly string[];
  }): Promise<boolean>;
}
