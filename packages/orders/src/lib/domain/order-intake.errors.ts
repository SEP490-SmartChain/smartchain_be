import { ApplicationError } from '@smartchain/shared';

export function orderIntakeError(
  code: string,
  category:
    | 'VALIDATION'
    | 'CONFLICT'
    | 'AUTHORIZATION'
    | 'BUSINESS_RULE'
    | 'NOT_FOUND',
  message: string,
  details?: Readonly<Record<string, string>>,
): ApplicationError {
  return new ApplicationError({
    category,
    code,
    message,
    messageKey: `orders.${code.split('.').at(-1)}`,
    ...(details === undefined ? {} : { details }),
  });
}
