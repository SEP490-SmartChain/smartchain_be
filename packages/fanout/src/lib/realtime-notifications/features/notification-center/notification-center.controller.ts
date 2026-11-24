import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import { AuthenticatedOnly, CurrentUser, type AuthPrincipal } from '@orca/iam';
import type { RealtimeCategory, RealtimeRoleCode } from '@orca/shared';

import {
  ALL_ORCA_ROLES,
  RealtimeDomainError,
  type NotificationListQueryDto,
  type NotificationListResponseDto,
  type NotificationReadAllResponseDto,
  type NotificationReadResponseDto,
  type RealtimePrincipal,
  type UnreadCountResponseDto,
} from '../../shared';
import {
  NotificationListViewDto,
  NotificationReadAllBodyDto,
  NotificationReadAllViewDto,
  NotificationReadViewDto,
  REALTIME_CATEGORIES,
  UnreadCountViewDto,
  isRealtimeCategory,
} from './notification-center.dto';
import { NotificationCenterService } from './notification-center.service';

const TENANT_ROLE_SET: ReadonlySet<string> = new Set<RealtimeRoleCode>([
  'SELLER_OWNER',
  'SELLER_STAFF',
]);
const PLATFORM_ROLE_SET: ReadonlySet<string> = new Set<RealtimeRoleCode>(
  ALL_ORCA_ROLES.filter((role) => !TENANT_ROLE_SET.has(role)),
);
const ORCA_ROLE_SET: ReadonlySet<string> = new Set<string>(ALL_ORCA_ROLES);

function isRealtimeRoleCode(role: string): role is RealtimeRoleCode {
  return ORCA_ROLE_SET.has(role);
}

/**
 * Converts an authenticated IAM `AuthPrincipal` into a fail-closed
 * `RealtimePrincipal`, keeping only active ORCA roles matching `actorScope`.
 */
export function toRealtimePrincipal(actor: AuthPrincipal): RealtimePrincipal {
  if (!actor || typeof actor !== 'object' || !actor.userId) {
    throw new RealtimeDomainError(
      401,
      'REALTIME.UNAUTHENTICATED',
      'Authentication required.',
    );
  }
  if (actor.actorScope !== 'TENANT' && actor.actorScope !== 'PLATFORM') {
    throw new RealtimeDomainError(
      403,
      'REALTIME.FORBIDDEN',
      'Invalid actor scope.',
    );
  }

  const scopeAllowedRoles =
    actor.actorScope === 'TENANT' ? TENANT_ROLE_SET : PLATFORM_ROLE_SET;
  const roles = (actor.roles ?? []).filter(
    (role): role is RealtimeRoleCode =>
      isRealtimeRoleCode(role) && scopeAllowedRoles.has(role),
  );
  if (roles.length === 0) {
    throw new RealtimeDomainError(
      403,
      'REALTIME.FORBIDDEN',
      'An active ORCA role matching the actor scope is required.',
    );
  }
  if (actor.actorScope === 'TENANT' && !actor.tenantId) {
    throw new RealtimeDomainError(
      403,
      'REALTIME.FORBIDDEN',
      'Tenant context is required for tenant principals.',
    );
  }

  return {
    userId: actor.userId,
    actorScope: actor.actorScope,
    tenantId: actor.actorScope === 'TENANT' ? actor.tenantId : null,
    roles,
    warehouseIds: actor.warehouseIds ?? [],
  };
}

/**
 * Parses and validates raw HTTP query strings into `NotificationListQueryDto`.
 */
export function parseListQuery(
  raw: Readonly<Record<string, string | undefined>> = {},
): NotificationListQueryDto {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RealtimeDomainError(
      400,
      'REALTIME.INVALID_QUERY',
      'Invalid notification query parameters.',
    );
  }

  let limit: number | undefined;
  const rawLimit = raw['limit'];
  if (rawLimit !== undefined) {
    const trimmed = String(rawLimit).trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'limit must be an integer between 1 and 100.',
      );
    }
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'limit must be an integer between 1 and 100.',
      );
    }
    limit = parsed;
  }

  let unreadOnly: boolean | undefined;
  const rawUnreadOnly = raw['unreadOnly'];
  if (rawUnreadOnly !== undefined) {
    const normalized = String(rawUnreadOnly).trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      unreadOnly = true;
    } else if (normalized === 'false' || normalized === '0') {
      unreadOnly = false;
    } else {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'unreadOnly must be a boolean.',
      );
    }
  }

  let category: RealtimeCategory | undefined;
  const rawCategory = raw['category'];
  if (rawCategory !== undefined) {
    const trimmed = String(rawCategory).trim();
    if (!isRealtimeCategory(trimmed)) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'category is invalid.',
      );
    }
    category = trimmed;
  }

  let cursor: string | undefined;
  const rawCursor = raw['cursor'];
  if (rawCursor !== undefined) {
    const trimmed = String(rawCursor).trim();
    if (trimmed.length === 0) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'Invalid pagination cursor.',
      );
    }
    cursor = trimmed;
  }

  return {
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit }),
    ...(unreadOnly === undefined ? {} : { unreadOnly }),
    ...(category === undefined ? {} : { category }),
  };
}

/**
 * C03 — Notification Center HTTP controller (`/api/v1/notifications`).
 *
 * Uses `@AuthenticatedOnly()` because mixed-scope `@RequireRoles` across
 * TENANT and PLATFORM roles fails closed in `AuthGuard.decideRoles`, and
 * `OrcaActionGuard` rejects unassigned warehouse staff (`warehouseIds: []`)
 * who still need to receive `platform_user.warehouses_assigned` notices.
 * `toRealtimePrincipal(actor)` enforces `ALL_ORCA_ROLES`, scope alignment, and
 * tenant requirements fail-closed. Static routes (`unread-count`, `read-all`)
 * are declared strictly before the parameterized `:id/read` route.
 */
@Controller('v1/notifications')
@ApiTags('notifications')
@ApiBearerAuth()
@AuthenticatedOnly()
export class NotificationCenterController {
  constructor(private readonly service: NotificationCenterService) {}

  @Get('unread-count')
  @ApiOperation({
    summary: 'Get unread in-app notification count for the current user',
  })
  @ApiOkResponse({ type: UnreadCountViewDto })
  async getUnreadCount(
    @CurrentUser() actor: AuthPrincipal,
  ): Promise<UnreadCountResponseDto> {
    return this.service.getUnreadCount(toRealtimePrincipal(actor));
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Mark all visible unread notifications as read for current user',
  })
  @ApiOkResponse({ type: NotificationReadAllViewDto })
  async markAllRead(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body?: NotificationReadAllBodyDto,
  ): Promise<NotificationReadAllResponseDto> {
    return this.service.markAllRead(
      toRealtimePrincipal(actor),
      body?.beforeIso,
    );
  }

  @Get()
  @ApiOperation({
    summary: 'List visible in-app notifications with cursor pagination',
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'unreadOnly', required: false, type: Boolean })
  @ApiQuery({
    name: 'category',
    required: false,
    enum: REALTIME_CATEGORIES,
  })
  @ApiOkResponse({ type: NotificationListViewDto })
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: Record<string, string | undefined> = {},
  ): Promise<NotificationListResponseDto> {
    return this.service.list(toRealtimePrincipal(actor), parseListQuery(query));
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Mark a single visible notification as read (idempotent)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: NotificationReadViewDto })
  async markRead(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<NotificationReadResponseDto> {
    return this.service.markRead(toRealtimePrincipal(actor), id);
  }
}
