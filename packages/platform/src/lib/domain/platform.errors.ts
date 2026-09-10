import { ApplicationError } from '@smartchain/shared';

export function tenantNotFound(idOrSlug: string): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'PLATFORM.TENANT_NOT_FOUND',
    message: `Tenant "${idOrSlug}" was not found.`,
    messageKey: 'platform.tenantNotFound',
    details: { idOrSlug },
  });
}

export function invalidTenantStatusTransition(
  currentStatus: string,
  newStatus: string,
): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code: 'PLATFORM.INVALID_STATUS_TRANSITION',
    message: `Cannot transition tenant from ${currentStatus} to ${newStatus}.`,
    messageKey: 'platform.invalidStatusTransition',
    details: { currentStatus, newStatus },
  });
}
