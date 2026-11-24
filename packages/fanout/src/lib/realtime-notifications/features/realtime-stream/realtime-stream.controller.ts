import {
  Controller,
  SetMetadata,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  AuthenticatedOnly,
  CurrentUser,
  roleScopeOf,
  type AuthPrincipal,
} from '@orca/iam';
import type { RealtimeRoleCode } from '@orca/shared';
import type { Observable } from 'rxjs';

import {
  ALL_ORCA_ROLES,
  RAW_SSE_RESPONSE_METADATA,
  RealtimeDomainError,
  type RealtimePrincipal,
} from '../../shared';
import { RealtimeStreamService } from './realtime-stream.service';

const ORCA_ROLE_SET: ReadonlySet<string> = new Set<string>(ALL_ORCA_ROLES);

function isRealtimeRoleCode(role: string): role is RealtimeRoleCode {
  return ORCA_ROLE_SET.has(role);
}

function toRealtimePrincipal(actor: AuthPrincipal): RealtimePrincipal {
  if (!actor.userId || actor.roles.length === 0) {
    throw new RealtimeDomainError(
      403,
      'REALTIME.FORBIDDEN',
      'Principal does not hold a valid ORCA realtime role.',
      'common.forbidden',
    );
  }
  const roles: RealtimeRoleCode[] = [];
  for (const role of actor.roles) {
    if (!isRealtimeRoleCode(role)) {
      throw new RealtimeDomainError(
        403,
        'REALTIME.FORBIDDEN',
        'Principal does not hold a valid ORCA realtime role.',
        'common.forbidden',
      );
    }
    const expectedScope = roleScopeOf(role);
    if (expectedScope !== actor.actorScope) {
      throw new RealtimeDomainError(
        403,
        'REALTIME.FORBIDDEN',
        'Principal role does not match actorScope.',
        'common.forbidden',
      );
    }
    roles.push(role);
  }
  if (actor.actorScope === 'TENANT') {
    if (!actor.tenantId) {
      throw new RealtimeDomainError(
        403,
        'REALTIME.FORBIDDEN',
        'Tenant principal is missing tenantId.',
        'common.forbidden',
      );
    }
  } else if (actor.actorScope === 'PLATFORM') {
    if (actor.tenantId !== null) {
      throw new RealtimeDomainError(
        403,
        'REALTIME.FORBIDDEN',
        'Platform principal must not specify tenantId.',
        'common.forbidden',
      );
    }
  } else {
    throw new RealtimeDomainError(
      403,
      'REALTIME.FORBIDDEN',
      'Principal actorScope is invalid.',
      'common.forbidden',
    );
  }
  return {
    userId: actor.userId,
    actorScope: actor.actorScope,
    tenantId: actor.tenantId,
    roles,
    warehouseIds: actor.warehouseIds ? [...actor.warehouseIds] : [],
  };
}

/**
 * Sellers (TENANT) and ORCA staff (PLATFORM) share this SSE endpoint:
 * - `@AuthenticatedOnly()` handles JWT authentication in `AuthGuard` without
 *   triggering `decideRoles` (which denies mixed-scope `@RequireRoles`) or
 *   `OrcaActionGuard` (which would block newly created unassigned warehouse staff
 *   with `warehouseIds: []` from receiving `platform_user.warehouses_assigned`).
 * - `toRealtimePrincipal` + `RealtimeStreamService` enforce strict ORCA role,
 *   `actorScope`, tenant, warehouse, and recipient isolation fail-closed.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@AuthenticatedOnly()
@Controller('v1/notifications')
export class RealtimeStreamController {
  constructor(private readonly streamService: RealtimeStreamService) {}

  @Sse('stream')
  @SetMetadata(RAW_SSE_RESPONSE_METADATA, true)
  stream(@CurrentUser() actor: AuthPrincipal): Observable<MessageEvent> {
    return this.streamService.openStream(toRealtimePrincipal(actor));
  }
}
