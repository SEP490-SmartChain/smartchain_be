import type { VisualPlanDto } from '../dto/warehouse-visual-layout.dto';
import { layoutError } from './warehouse-layout.error';

/** Schematic grid coordinates, never physical inventory movements or metre dimensions. */
export function validateVisualPlan(
  plan: VisualPlanDto,
  bins: readonly { id: string; zoneId: string }[],
): void {
  const zones = new Map(plan.zones.map((zone) => [zone.zoneId, zone]));
  const actualBins = new Map(bins.map((bin) => [bin.id, bin]));
  for (const zone of plan.zones) {
    if (zone.x + zone.width > plan.width || zone.z + zone.depth > plan.depth)
      throw layoutError('INVALID');
    for (const other of plan.zones) {
      if (
        zone.zoneId !== other.zoneId &&
        zone.x < other.x + other.width &&
        zone.x + zone.width > other.x &&
        zone.z < other.z + other.depth &&
        zone.z + zone.depth > other.z
      )
        throw layoutError('INVALID');
    }
  }
  const occupied = new Set<string>();
  for (const bin of plan.bins) {
    const actual = actualBins.get(bin.binId);
    const zone = actual && zones.get(actual.zoneId);
    if (!zone || bin.x >= zone.width || bin.z >= zone.depth)
      throw layoutError('INVALID');
    const cell = `${zone.zoneId}:${bin.x}:${bin.z}`;
    if (occupied.has(cell)) throw layoutError('INVALID');
    occupied.add(cell);
  }
}

export function canonicalVisualPlan(plan: VisualPlanDto): string {
  return JSON.stringify({
    schemaVersion: plan.schemaVersion,
    width: plan.width,
    depth: plan.depth,
    zones: [...plan.zones]
      .sort((a, b) => a.zoneId.localeCompare(b.zoneId))
      .map(({ zoneId, x, z, width, depth }) => ({
        zoneId,
        x,
        z,
        width,
        depth,
      })),
    bins: [...plan.bins]
      .sort((a, b) => a.binId.localeCompare(b.binId))
      .map(({ binId, x, z }) => ({ binId, x, z })),
  });
}
