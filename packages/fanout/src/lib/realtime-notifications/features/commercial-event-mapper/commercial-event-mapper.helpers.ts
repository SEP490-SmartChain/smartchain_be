import type {
  RealtimeCategory,
  RealtimeParams,
  RealtimePrimitive,
  RealtimeSeverity,
  RealtimeTarget,
  RealtimeUiSyncPayload,
} from '@orca/shared';

import {
  type EventMappingOutput,
  type MappedNotificationIntent,
  type RealtimeMapperInput,
  sanitizeParamsForRole,
  sanitizeTargetPath,
} from '../../shared';

export const EMPTY_MAPPING_OUTPUT: EventMappingOutput = {
  notifications: [],
  uiSyncs: [],
};

export type TenantRoleCode = 'SELLER_OWNER' | 'SELLER_STAFF';
export type PlatformRoleCode =
  | 'WAREHOUSE_MANAGER'
  | 'WAREHOUSE_STAFF'
  | 'OPS_DISPATCHER'
  | 'ORCA_ACCOUNTANT'
  | 'ORCA_ADMIN';

const ENVELOPE_NOISE_KEYS: ReadonlySet<string> = new Set([
  'version',
  'schemaVersion',
  'eventId',
  'eventType',
  'occurredAt',
  'recordedAt',
  'ownerScope',
  'actorUserId',
  'actorPlatformUserId',
  'operationKey',
]);

const SECRET_FIELD_PATTERN =
  /(secret|token|password|credential|privatekey|apikey|signature|acceptanceip)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Unwraps nested `payload.payload` outbox envelopes while preserving top-level fields.
 */
export function extractPayloadData(
  payload: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const nested = payload['payload'];
  if (isRecord(nested)) {
    return { ...payload, ...nested };
  }
  return { ...payload };
}

export function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function primitiveValue(value: unknown): RealtimePrimitive | undefined {
  if (value === null) {
    return null;
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

export function firstString(
  data: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const candidate = nonEmptyString(data[key]);
    if (candidate !== null) {
      return candidate;
    }
  }
  return null;
}

export function readUpperStatus(
  data: Readonly<Record<string, unknown>>,
  keys: readonly string[] = ['status', 'level', 'decision'],
): string | null {
  const raw = firstString(data, keys);
  return raw ? raw.toUpperCase() : null;
}

export function resolveWarehouseId(
  input: RealtimeMapperInput,
  data: Readonly<Record<string, unknown>>,
): string | null {
  return (
    nonEmptyString(input.warehouseId) ?? nonEmptyString(data['warehouseId'])
  );
}

export function resolveWarehouseCount(
  data: Readonly<Record<string, unknown>>,
): number | null {
  const after = data['after'];
  if (isRecord(after) && Array.isArray(after['warehouseIds'])) {
    return after['warehouseIds'].length;
  }
  if (Array.isArray(data['warehouseIds'])) {
    return data['warehouseIds'].length;
  }
  return finiteNumber(data['warehouseCount']);
}

export function extractScalarParams(
  data: Readonly<Record<string, unknown>>,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const collected: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (ENVELOPE_NOISE_KEYS.has(key) || SECRET_FIELD_PATTERN.test(key)) {
      continue;
    }
    const primitive = primitiveValue(value);
    if (primitive !== undefined) {
      collected[key] = primitive;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined && !SECRET_FIELD_PATTERN.test(key)) {
      collected[key] = value;
    }
  }
  return collected;
}

export function tenantTarget(
  tenantId: string,
  targetRole: TenantRoleCode,
  recipientUserId: string | null = null,
): RealtimeTarget {
  return {
    actorScope: 'TENANT',
    tenantId,
    targetRole,
    recipientUserId,
    warehouseId: null,
  };
}

export function platformTarget(
  targetRole: PlatformRoleCode | null,
  warehouseId: string | null = null,
  recipientUserId: string | null = null,
): RealtimeTarget {
  return {
    actorScope: 'PLATFORM',
    tenantId: null,
    warehouseId,
    targetRole,
    recipientUserId,
  };
}

export function buildDedupKey(
  topic: string,
  eventId: string,
  target: RealtimeTarget,
): string {
  const roleOrUser =
    target.targetRole && target.recipientUserId
      ? `${target.targetRole}:${target.recipientUserId}`
      : (target.targetRole ?? target.recipientUserId ?? 'BROADCAST');
  return `${topic}:${eventId}:${roleOrUser}`;
}

export function eventI18nKeys(topic: string): {
  readonly titleKey: string;
  readonly bodyKey: string;
} {
  const slug = topic.replace(/\./g, '_');
  return {
    titleKey: `Notifications.events.${slug}.title`,
    bodyKey: `Notifications.events.${slug}.body`,
  };
}

export interface UiSyncSpec {
  readonly syncAreas: readonly string[];
  readonly status?: string | null;
  readonly meta?: RealtimeParams;
}

export function buildUiSyncPayload(
  topic: string,
  resourceType: string,
  resourceId: string | null,
  occurredAt: string,
  spec: UiSyncSpec,
): RealtimeUiSyncPayload {
  return {
    topic,
    syncAreas: [...spec.syncAreas],
    resourceType,
    resourceId,
    ...(spec.status !== undefined ? { status: spec.status } : {}),
    occurredAt,
    ...(spec.meta !== undefined ? { meta: spec.meta } : {}),
  };
}

export interface NotificationSpec {
  readonly target: RealtimeTarget;
  readonly category: RealtimeCategory;
  readonly severity: RealtimeSeverity;
  readonly targetPath: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly params: Readonly<Record<string, unknown>>;
  readonly uiSync?: UiSyncSpec;
}

export function buildNotificationIntent(
  input: RealtimeMapperInput,
  spec: NotificationSpec,
): MappedNotificationIntent {
  const keys = eventI18nKeys(input.topic);
  return {
    dedupKey: buildDedupKey(input.topic, input.eventId, spec.target),
    topic: input.topic,
    category: spec.category,
    severity: spec.severity,
    target: spec.target,
    titleKey: keys.titleKey,
    bodyKey: keys.bodyKey,
    params: sanitizeParamsForRole(spec.params, spec.target.targetRole),
    targetPath: sanitizeTargetPath(spec.targetPath),
    resourceType: spec.resourceType,
    resourceId: spec.resourceId,
    ...(spec.uiSync
      ? {
          uiSync: buildUiSyncPayload(
            input.topic,
            spec.resourceType,
            spec.resourceId,
            input.occurredAt,
            spec.uiSync,
          ),
        }
      : {}),
  };
}
