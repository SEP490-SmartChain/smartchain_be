import type { ConfigService } from '@nestjs/config';
import { inventoryError } from './inventory-operation.errors';

export type DemandForecastRegion = 'NORTH' | 'CENTRAL' | 'SOUTH';

export function replenishmentProvinceRegions(
  config: ConfigService,
): Readonly<Record<string, DemandForecastRegion>> {
  const raw = config.get<string>('REPLENISHMENT_PROVINCE_REGIONS_JSON');
  if (!raw) return { '01': 'NORTH', '48': 'CENTRAL', '79': 'SOUTH' };

  const invalidConfig = () =>
    inventoryError(
      'INVALID_REPLENISHMENT_CONFIG',
      'Replenishment configuration is invalid.',
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw invalidConfig();
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidConfig();
  }

  const regions = new Map<string, DemandForecastRegion>();
  for (const [province, region] of Object.entries(parsed)) {
    if (region !== 'NORTH' && region !== 'CENTRAL' && region !== 'SOUTH') {
      throw invalidConfig();
    }
    regions.set(province, region);
  }
  return Object.fromEntries(regions);
}
