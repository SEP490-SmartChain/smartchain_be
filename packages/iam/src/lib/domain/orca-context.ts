import { ApplicationError } from '@smartchain/shared';
import {
  type OrcaRlsAction,
  type OrcaRlsContext,
  validateOrcaRlsContext,
} from '@smartchain/db';

import type { AuthPrincipal } from './auth.types';

export interface BuildOrcaContextOptions {
  readonly warehouseId?: string;
  readonly tenantId?: string;
}

/**
 * Derives a strongly-typed OrcaRlsContext from an authenticated AuthPrincipal.
 * Invariants:
 * - TENANT: derives sellerUserId from principal.userId, tenantId from principal.tenantId.
 * - PLATFORM: derives platformUserId from principal.userId, never populates sellerUserId.
 * - Validates format of action and mutually-exclusive actor identities before returning.
 */
export function buildOrcaContext(
  principal: AuthPrincipal,
  action: OrcaRlsAction,
  options?: BuildOrcaContextOptions,
): OrcaRlsContext {
  if (!principal) {
    throw new ApplicationError({
      category: 'AUTHENTICATION',
      code: 'AUTH.PRINCIPAL_REQUIRED',
      message: 'Authenticated principal is required to build ORCA RLS context.',
    });
  }

  let context: OrcaRlsContext;

  if (principal.actorScope === 'TENANT') {
    const tenantId = principal.tenantId ?? options?.tenantId;
    if (!tenantId || tenantId.trim().length === 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.TENANT_REQUIRED',
        message: 'Tenant ID is required for TENANT actor scope.',
      });
    }

    context = {
      actorScope: 'TENANT',
      sellerUserId: principal.userId,
      tenantId,
      ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
      action,
    };
  } else if (principal.actorScope === 'PLATFORM') {
    context = {
      actorScope: 'PLATFORM',
      platformUserId: principal.userId,
      ...(options?.tenantId ? { tenantId: options.tenantId } : {}),
      ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
      action,
    };
  } else {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.INVALID_ACTOR_SCOPE',
      message: `Invalid actor scope "${String((principal as { actorScope?: unknown }).actorScope)}".`,
    });
  }

  validateOrcaRlsContext(context);
  return context;
}
