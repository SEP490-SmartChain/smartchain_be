/** UC-77/98 projections accept synthetic inputs only; they have no persistence authority. */
export type SimulationStrategy =
  | 'NEAREST_WAREHOUSE'
  | 'EXPIRY_FIRST'
  | 'TOTAL_COST';
export interface AllocationSimulationProjection {
  readonly basis: 'SIMULATED_INPUT';
  readonly strategy: SimulationStrategy;
  readonly status: 'PLANNED' | 'BACKORDER' | 'MANUAL_REVIEW';
  readonly reason: string;
  readonly candidates: readonly {
    readonly warehouseId: string;
    readonly proximity: number;
    readonly eligible: boolean;
    readonly stock: Readonly<Record<string, number>>;
  }[];
  readonly lots: readonly {
    readonly stockId: string;
    readonly warehouseId: string;
    readonly lotId: string;
    readonly eligible: boolean;
  }[];
  readonly parcels: readonly {
    readonly warehouseId: string;
    readonly codVnd: string;
    readonly lines: readonly {
      readonly productId: string;
      readonly qty: number;
      readonly lots: readonly {
        readonly stockId: string;
        readonly lotId: string;
        readonly binId: string;
        readonly qty: number;
      }[];
    }[];
  }[];
  readonly estimatedTotalVnd: string | null;
  readonly globalOptimum: false;
}
export abstract class AllocationSimulationPort {
  abstract preview(
    input: unknown,
    strategy: SimulationStrategy,
  ): AllocationSimulationProjection;
}
export interface CarrierSimulationProjection {
  readonly basis: 'SIMULATED_INPUT';
  readonly selectedServiceId: string | null;
  readonly candidates: readonly {
    readonly serviceId: string;
    readonly status: 'QUOTED' | 'UNAVAILABLE';
    readonly reason: string | null;
    readonly tariffVersion: string | null;
    readonly roundedWeightG: number | null;
    readonly totalVnd: string | null;
  }[];
}
export abstract class CarrierSimulationPort {
  abstract preview(
    input: unknown,
    orderedServiceIds: readonly string[],
  ): CarrierSimulationProjection;
}
