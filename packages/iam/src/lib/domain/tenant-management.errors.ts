import { ApplicationError } from '@smartchain/shared';

export function tenantNotFound(idOrSlug: string): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'IAM.TENANT_NOT_FOUND',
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
    code: 'IAM.INVALID_STATUS_TRANSITION',
    message: `Cannot transition tenant from ${currentStatus} to ${newStatus}.`,
    messageKey: 'platform.invalidStatusTransition',
    details: { currentStatus, newStatus },
  });
}

export function invalidDateRange(from: string, to: string): ApplicationError {
  return new ApplicationError({
    category: 'BUSINESS_RULE',
    code: 'IAM.INVALID_DATE_RANGE',
    message: `End date "${to}" must be greater than or equal to start date "${from}".`,
    messageKey: 'validation.dateRange',
    details: { from, to },
  });
}
