import type { AuthPrincipal } from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';

/**
 * Tenant có hiệu lực của route workspace. Role workspace (TENANT_ADMIN,
 * DISPATCHER, ACCOUNTANT) luôn gắn với một tenant nên nhánh `null` không xảy
 * ra khi `@RequireRoles` chỉ cho role workspace, nhưng vẫn kiểm tra tường minh
 * thay vì ép kiểu `as string`.
 */
export function requireTenantId(actor: AuthPrincipal): string {
  if (actor.tenantId === null) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.FORBIDDEN',
      message: 'A tenant workspace is required.',
      messageKey: 'common.forbidden',
    });
  }
  return actor.tenantId;
}
