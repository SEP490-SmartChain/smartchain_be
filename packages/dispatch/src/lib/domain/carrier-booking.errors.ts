import {
  ApplicationError,
  type ApplicationErrorCategory,
} from '@smartchain/shared';

export function bookingError(
  reason: string,
  category: ApplicationErrorCategory = 'BUSINESS_RULE',
): ApplicationError {
  return new ApplicationError({
    code: `DISPATCH.${reason}`,
    category,
    message: `Carrier operation requires attention (${reason}).`,
    // A creation with an uncertain outcome must be reconciled, never blindly retried.
    retryable: false,
  });
}
