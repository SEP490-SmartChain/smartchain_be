import type { Request } from 'express';

import { ApplicationError } from '@smartchain/shared';

export function verifyAuthOrigin(
  request: Request,
  configuredOrigin: string,
): void {
  const origin = request.headers.origin;
  const isJson = request.is('application/json');
  if (!isJson || (origin && origin !== configuredOrigin)) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.FORBIDDEN',
      message: 'Request origin is not allowed.',
      messageKey: 'common.forbidden',
    });
  }
}
