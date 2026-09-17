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
