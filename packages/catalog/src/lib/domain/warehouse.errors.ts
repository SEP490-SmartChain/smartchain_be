import { ApplicationError } from '@smartchain/shared';

export function warehouseNotFound(): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'WAREHOUSE.NOT_FOUND',
    message: 'Warehouse was not found in this workspace.',
    messageKey: 'warehouse.notFound',
  });
}
