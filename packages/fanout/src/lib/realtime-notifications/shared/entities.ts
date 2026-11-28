import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';

import {
  ApplicationError,
  type ApplicationErrorCategory,
  type RealtimeActorScope,
  type RealtimeCategory,
  type RealtimeNotificationPayload,
  type RealtimeParams,
  type RealtimePrimitive,
  type RealtimeRoleCode,
  type RealtimeSeverity,
  type RealtimeTarget,
  type RealtimeUiSyncPayload,
} from '@orca/shared';

export const COLLECTIONS = {
  IN_APP_NOTIFICATIONS: 'in_app_notifications',
  IN_APP_NOTIFICATION_READS: 'in_app_notification_reads',
  OUTBOX_EVENTS: 'outbox_events',
  RELAY_CURSORS: 'relay_cursors',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

export const RAW_SSE_RESPONSE_METADATA = 'orca:raw-response';

export const ALL_ORCA_ROLES: readonly RealtimeRoleCode[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
];

export const PLATFORM_WIDE_ROLES: readonly RealtimeRoleCode[] = [
  'ORCA_ADMIN',
  'ORCA_ACCOUNTANT',
];

export interface InAppNotificationDoc {
  readonly id: string;
  readonly dedupKey: string;
  readonly topic: string;
  readonly category: RealtimeCategory;
  readonly severity: RealtimeSeverity;
  readonly actorScope: RealtimeActorScope;
  readonly tenantId: string | null;
  readonly warehouseId: string | null;
  readonly targetRole: RealtimeRoleCode | null;
  readonly recipientUserId: string | null;
  readonly titleKey: string;
  readonly bodyKey: string;
  readonly params: RealtimeParams;
  readonly targetPath: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly createdAt: string;
}

export interface InAppNotificationReadDoc {
  readonly id: string;
  readonly notificationId: string;
  readonly userId: string;
  readonly readAt: string;
}

export interface OutboxEventDoc {
  readonly id: string;
  readonly tenantId: string | null;
  readonly warehouseId: string | null;
  readonly ownerScope: RealtimeActorScope;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface RelayCursorDoc {
  readonly id: string;
  readonly lastCreatedAt: string;
  readonly lastEventId: string;
  readonly updatedAt: string;
}

export interface CollectionMap {
  [COLLECTIONS.IN_APP_NOTIFICATIONS]: InAppNotificationDoc;
  [COLLECTIONS.IN_APP_NOTIFICATION_READS]: InAppNotificationReadDoc;
  [COLLECTIONS.OUTBOX_EVENTS]: OutboxEventDoc;
  [COLLECTIONS.RELAY_CURSORS]: RelayCursorDoc;
}

export interface CollectionPort<T> {
  findById(id: string): Promise<T | null>;
  findOne(predicate: (doc: T) => boolean): Promise<T | null>;
  findMany(predicate: (doc: T) => boolean): Promise<readonly T[]>;
  insert(doc: T): Promise<T>;
  insertIfAbsent(doc: T): Promise<T>;
  update(id: string, updater: (current: T) => T): Promise<T>;
  updateMany(
    predicate: (doc: T) => boolean,
    updater: (current: T) => T,
  ): Promise<number>;
}

export interface ContentPersistence {
  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]>;
  runInTransaction<R>(
    lockKey: string,
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R>;
}

export interface RealtimeClockPort {
  now(): Date;
  nowIso(): string;
}

export interface RealtimePrincipal {
  readonly userId: string;
  readonly actorScope: RealtimeActorScope;
  readonly tenantId: string | null;
  readonly roles: readonly RealtimeRoleCode[];
  readonly warehouseIds: readonly string[];
}

export interface InAppNotificationDto {
  readonly id: string;
  readonly dedupKey: string;
  readonly topic: string;
  readonly category: RealtimeCategory;
  readonly severity: RealtimeSeverity;
  readonly titleKey: string;
  readonly bodyKey: string;
  readonly params: RealtimeParams;
  readonly targetPath: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly createdAt: string;
  readonly isRead: boolean;
  readonly readAt: string | null;
}

export interface NotificationListQueryDto {
  readonly cursor?: string;
  readonly limit?: number;
  readonly unreadOnly?: boolean;
  readonly category?: RealtimeCategory;
}

export interface NotificationListResponseDto {
  readonly items: readonly InAppNotificationDto[];
  readonly unreadCount: number;
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

export interface NotificationReadResponseDto {
  readonly id: string;
  readonly readAt: string;
  readonly unreadCount: number;
}

export interface NotificationReadAllResponseDto {
  readonly markedCount: number;
  readonly unreadCount: number;
}

export interface UnreadCountResponseDto {
  readonly unreadCount: number;
}

export interface MappedNotificationIntent {
  readonly dedupKey: string;
  readonly topic: string;
  readonly category: RealtimeCategory;
  readonly severity: RealtimeSeverity;
  readonly target: RealtimeTarget;
  readonly titleKey: string;
  readonly bodyKey: string;
  readonly params: RealtimeParams;
  readonly targetPath: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly uiSync?: RealtimeUiSyncPayload;
}

export interface MappedUiSyncIntent {
  readonly target: RealtimeTarget;
  readonly uiSync: RealtimeUiSyncPayload;
}

export interface EventMappingOutput {
  readonly notifications: readonly MappedNotificationIntent[];
  readonly uiSyncs: readonly MappedUiSyncIntent[];
}

export interface RealtimeMapperInput {
  readonly eventId: string;
  readonly topic: string;
  readonly tenantId: string | null;
  readonly warehouseId: string | null;
  readonly recipientUserId?: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly occurredAt: string;
}

export interface RealtimeEventMapperPort {
  supports(topic: string): boolean;
  map(input: RealtimeMapperInput): EventMappingOutput;
}

const REALTIME_ERROR_CATEGORY: Readonly<
  Record<number, ApplicationErrorCategory>
> = {
  400: 'VALIDATION',
  401: 'AUTHENTICATION',
  403: 'AUTHORIZATION',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'BUSINESS_RULE',
};

export function realtimeErrorCategory(
  statusCode: number,
): ApplicationErrorCategory {
  return REALTIME_ERROR_CATEGORY[statusCode] ?? 'UNEXPECTED';
}

export class RealtimeDomainError extends ApplicationError {
  readonly statusCode: number;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    messageKey = 'common.error',
  ) {
    super({
      category: realtimeErrorCategory(statusCode),
      code,
      message,
      messageKey,
    });
    this.statusCode = statusCode;
  }
}

export function newDocumentId(): string {
  return randomUUID();
}

export function contentHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function createdFields(nowIso: string) {
  return { createdAt: nowIso } as const;
}

export function sanitizeTargetPath(path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    return '/';
  }
  return path.slice(0, 400);
}

const SENSITIVE_FIELD_PATTERN =
  /(vnd|amount|price|money|fee|cost|cod|revenue|debt|balance|deposit|payout|email|phone|secret|token|password|tax)/i;

export function sanitizeParamsForRole(
  params: Readonly<Record<string, unknown>>,
  targetRole: RealtimeRoleCode | null,
): RealtimeParams {
  const result: Record<string, RealtimePrimitive> = {};
  const stripFinancial = targetRole === 'WAREHOUSE_STAFF';
  for (const [key, value] of Object.entries(params)) {
    const isWaveCode =
      key === 'waveCode' &&
      typeof value === 'string' &&
      /^PICK-[0-9a-f-]{36}$/i.test(value);
    if (stripFinancial && SENSITIVE_FIELD_PATTERN.test(key) && !isWaveCode) {
      continue;
    }
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      if (typeof value === 'number' && !Number.isFinite(value)) {
        continue;
      }
      result[key] =
        typeof value === 'string' && value.length > 160
          ? value.slice(0, 160)
          : value;
    }
  }
  return result;
}

export function canonicalChannelKeys(
  target: RealtimeTarget,
): readonly string[] {
  const keys = new Set<string>();
  if (target.recipientUserId) {
    keys.add(`orca:rt:user:${target.recipientUserId}`);
  }
  if (target.actorScope === 'TENANT') {
    if (target.targetRole) {
      keys.add(`orca:rt:tenant:${target.tenantId}:${target.targetRole}`);
    } else if (!target.recipientUserId) {
      keys.add(`orca:rt:tenant:${target.tenantId}:SELLER_OWNER`);
      keys.add(`orca:rt:tenant:${target.tenantId}:SELLER_STAFF`);
    }
  } else if (target.warehouseId) {
    if (target.targetRole) {
      keys.add(`orca:rt:wh:${target.warehouseId}:${target.targetRole}`);
    } else if (!target.recipientUserId) {
      keys.add(`orca:rt:wh:${target.warehouseId}:WAREHOUSE_MANAGER`);
      keys.add(`orca:rt:wh:${target.warehouseId}:WAREHOUSE_STAFF`);
      keys.add(`orca:rt:wh:${target.warehouseId}:OPS_DISPATCHER`);
    }
  } else if (target.targetRole) {
    keys.add(`orca:rt:platform:${target.targetRole}`);
  } else if (!target.recipientUserId) {
    keys.add('orca:rt:platform:ORCA_ADMIN');
  }
  return [...keys];
}

export function resolvePrincipalChannels(
  principal: RealtimePrincipal,
): readonly string[] {
  if (!principal.userId || principal.roles.length === 0) {
    return [];
  }
  const channels = new Set<string>([`orca:rt:user:${principal.userId}`]);
  if (principal.actorScope === 'TENANT') {
    if (!principal.tenantId) {
      return [];
    }
    for (const role of principal.roles) {
      if (role === 'SELLER_OWNER' || role === 'SELLER_STAFF') {
        channels.add(`orca:rt:tenant:${principal.tenantId}:${role}`);
      }
    }
    return [...channels];
  }

  for (const role of principal.roles) {
    if (role === 'ORCA_ADMIN' || role === 'ORCA_ACCOUNTANT') {
      channels.add(`orca:rt:platform:${role}`);
    }
    if (
      role === 'WAREHOUSE_MANAGER' ||
      role === 'WAREHOUSE_STAFF' ||
      role === 'OPS_DISPATCHER'
    ) {
      for (const warehouseId of principal.warehouseIds) {
        channels.add(`orca:rt:wh:${warehouseId}:${role}`);
      }
    }
  }
  return [...channels];
}

export function isNotificationVisibleToPrincipal(
  doc: Pick<
    InAppNotificationDoc,
    'actorScope' | 'tenantId' | 'warehouseId' | 'targetRole' | 'recipientUserId'
  >,
  principal: RealtimePrincipal,
): boolean {
  if (!principal.userId || principal.roles.length === 0) {
    return false;
  }
  if (doc.actorScope !== principal.actorScope) {
    return false;
  }
  if (doc.recipientUserId && doc.recipientUserId !== principal.userId) {
    return false;
  }
  if (doc.targetRole && !principal.roles.includes(doc.targetRole)) {
    return false;
  }
  if (principal.actorScope === 'TENANT') {
    return Boolean(principal.tenantId && doc.tenantId === principal.tenantId);
  }
  if (doc.warehouseId && !principal.warehouseIds.includes(doc.warehouseId)) {
    return false;
  }
  return true;
}

export function toNotificationDto(
  doc: InAppNotificationDoc,
  readAt: string | null,
  principalRoles: readonly RealtimeRoleCode[],
): InAppNotificationDto {
  const isStaffOnly =
    principalRoles.length > 0 &&
    principalRoles.every((r) => r === 'WAREHOUSE_STAFF');
  const params = isStaffOnly
    ? sanitizeParamsForRole(doc.params, 'WAREHOUSE_STAFF')
    : doc.params;
  return {
    id: doc.id,
    dedupKey: doc.dedupKey,
    topic: doc.topic,
    category: doc.category,
    severity: doc.severity,
    titleKey: doc.titleKey,
    bodyKey: doc.bodyKey,
    params,
    targetPath: doc.targetPath,
    resourceType: doc.resourceType,
    resourceId: doc.resourceId,
    createdAt: doc.createdAt,
    isRead: readAt !== null,
    readAt,
  };
}

export function toPayloadFromDoc(
  doc: InAppNotificationDoc,
): RealtimeNotificationPayload {
  return {
    id: doc.id,
    dedupKey: doc.dedupKey,
    topic: doc.topic,
    category: doc.category,
    severity: doc.severity,
    titleKey: doc.titleKey,
    bodyKey: doc.bodyKey,
    params: doc.params,
    targetPath: doc.targetPath,
    resourceType: doc.resourceType,
    resourceId: doc.resourceId,
    createdAt: doc.createdAt,
    isRead: false,
    readAt: null,
  };
}
