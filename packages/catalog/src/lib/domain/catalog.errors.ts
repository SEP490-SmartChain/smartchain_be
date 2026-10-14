import { ApplicationError } from '@smartchain/shared';

export function carrierNotFound(id: string): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'CATALOG.CARRIER_NOT_FOUND',
    message: `Carrier "${id}" was not found.`,
    messageKey: 'platform.carrierNotFound',
    details: { id },
  });
}

type CatalogErrorCategory =
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION'
  | 'BUSINESS_RULE';

function catalogError(
  category: CatalogErrorCategory,
  code: string,
  messageKey: string,
  message: string,
  details?: Record<string, unknown>,
): ApplicationError {
  return new ApplicationError({
    category,
    code: `CATALOG.${code}`,
    message,
    messageKey: `carrierCatalog.${messageKey}`,
    ...(details ? { details } : {}),
  });
}

export const carrierCatalogErrors = {
  carrierCodeDuplicate: (code: string) =>
    catalogError(
      'CONFLICT',
      'CARRIER_CODE_DUPLICATE',
      'carrierCodeDuplicate',
      'A carrier with this code already exists.',
      { code },
    ),
  carrierStaleUpdate: (id: string) =>
    catalogError(
      'CONFLICT',
      'CARRIER_STALE_UPDATE',
      'staleUpdate',
      'The carrier was changed by someone else. Reload and retry.',
      { id },
    ),
  serviceNotFound: (id: string) =>
    catalogError(
      'NOT_FOUND',
      'SERVICE_NOT_FOUND',
      'serviceNotFound',
      'Carrier service was not found.',
      { id },
    ),
  serviceCodeDuplicate: (code: string) =>
    catalogError(
      'CONFLICT',
      'SERVICE_CODE_DUPLICATE',
      'serviceCodeDuplicate',
      'This carrier already has a service with this code.',
      { code },
    ),
  serviceStaleUpdate: (id: string) =>
    catalogError(
      'CONFLICT',
      'SERVICE_STALE_UPDATE',
      'staleUpdate',
      'The service was changed by someone else. Reload and retry.',
      { id },
    ),
  serviceInUse: (id: string) =>
    catalogError(
      'CONFLICT',
      'SERVICE_IN_USE',
      'serviceInUse',
      'The volumetric divisor cannot change while rate cards reference this service.',
      { id },
    ),
  serviceInvalidLimits: () =>
    catalogError(
      'VALIDATION',
      'SERVICE_INVALID_LIMITS',
      'serviceInvalidLimits',
      'The dimension sum limit must not be smaller than any single dimension limit.',
    ),
  emptyUpdate: () =>
    catalogError(
      'VALIDATION',
      'EMPTY_UPDATE',
      'emptyUpdate',
      'At least one field to update is required.',
    ),
  provinceNotFound: (codes: readonly string[]) =>
    catalogError(
      'BUSINESS_RULE',
      'PROVINCE_NOT_FOUND',
      'provinceNotFound',
      'The province code is not in the administrative catalogue.',
      { codes },
    ),
  zoneNotFound: (id: string) =>
    catalogError(
      'NOT_FOUND',
      'ZONE_NOT_FOUND',
      'zoneNotFound',
      'Carrier zone route was not found.',
      { id },
    ),
  zoneRouteDuplicate: (fromProvince: string, toProvince: string) =>
    catalogError(
      'CONFLICT',
      'ZONE_ROUTE_DUPLICATE',
      'zoneRouteDuplicate',
      'This carrier already has a zone for the route.',
      { fromProvince, toProvince },
    ),
  zoneStaleUpdate: (id: string) =>
    catalogError(
      'CONFLICT',
      'ZONE_STALE_UPDATE',
      'staleUpdate',
      'The zone route was changed by someone else. Reload and retry.',
      { id },
    ),
  zoneInUse: (zone: string) =>
    catalogError(
      'CONFLICT',
      'ZONE_IN_USE',
      'zoneInUse',
      'Rate cards still use this zone code; it cannot be removed or renamed.',
      { zone },
    ),
};
