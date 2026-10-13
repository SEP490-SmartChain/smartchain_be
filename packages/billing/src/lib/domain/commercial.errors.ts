import {
  ApplicationError,
  type ApplicationErrorCategory,
} from '@smartchain/shared';

export function commercialError(
  reason: string,
  message: string,
  category: ApplicationErrorCategory = 'CONFLICT',
): ApplicationError {
  return new ApplicationError({
    category,
    code: `COMMERCIAL.${reason}`,
    message,
    messageKey: `commercial.${reason}`,
  });
}
