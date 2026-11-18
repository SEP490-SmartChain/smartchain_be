/**
 * System seller freight tariff version: sellers pay the carrier's negotiated API price per parcel
 * (docs/API-DIRECT-FREIGHT-PRICING.md). New agreements reference it when no tariff is chosen.
 */
export const CARRIER_API_FREIGHT_TARIFF_CODE = 'CARRIER_API';

/** Where-clause for the freight tariff an agreement references: the chosen one, else CARRIER_API. */
export function freightTariffSelector(freightTariffVersionId?: string): {
  status: 'PUBLISHED';
  id?: string;
  code?: string;
} {
  return freightTariffVersionId
    ? { id: freightTariffVersionId, status: 'PUBLISHED' }
    : { code: CARRIER_API_FREIGHT_TARIFF_CODE, status: 'PUBLISHED' };
}
