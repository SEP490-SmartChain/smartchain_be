export const ZONE_TYPES = [
  'RECEIVING',
  'STORAGE',
  'PACKING',
  'QUARANTINE',
] as const;
export type ZoneType = (typeof ZONE_TYPES)[number];
export interface WarehouseZone {
  readonly id: string;
  readonly warehouseId: string;
  readonly code: string;
  readonly zoneType: ZoneType;
  readonly isActive: boolean;
  readonly updatedAt: Date;
}
export interface WarehouseBin {
  readonly id: string;
  readonly warehouseId: string;
  readonly zoneId: string;
  readonly code: string;
  readonly barcode: string;
  readonly maxWeightG: string;
  readonly maxVolumeM3: string;
  readonly isActive: boolean;
  readonly version: number;
}
export interface LayoutPage<T> {
  readonly items: readonly T[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}
export interface BulkBinRange {
  readonly aisleStart: number;
  readonly aisleCount: number;
  readonly rackStart: number;
  readonly rackCount: number;
  readonly levelStart: number;
  readonly levelCount: number;
}
export interface BinCapacity {
  readonly maxWeightG: string;
  readonly maxVolumeM3: string;
}

export function generateBinCodes(
  warehouseCode: string,
  zoneCode: string,
  range: BulkBinRange,
): readonly string[] {
  const dimensions = [
    [range.aisleStart, range.aisleCount],
    [range.rackStart, range.rackCount],
    [range.levelStart, range.levelCount],
  ] as const;
  if (
    dimensions.some(
      ([start, count]) =>
        !Number.isInteger(start) ||
        !Number.isInteger(count) ||
        start < 1 ||
        count < 1 ||
        start + count - 1 > 99,
    ) ||
    range.aisleCount * range.rackCount * range.levelCount > 200
  )
    return [];
  const codes: string[] = [];
  for (
    let aisle = range.aisleStart;
    aisle < range.aisleStart + range.aisleCount;
    aisle++
  )
    for (
      let rack = range.rackStart;
      rack < range.rackStart + range.rackCount;
      rack++
    )
      for (
        let level = range.levelStart;
        level < range.levelStart + range.levelCount;
        level++
      )
        codes.push(
          `${warehouseCode}-${zoneCode}-${String(aisle).padStart(2, '0')}-${String(rack).padStart(2, '0')}-${String(level).padStart(2, '0')}`,
        );
  return codes;
}
