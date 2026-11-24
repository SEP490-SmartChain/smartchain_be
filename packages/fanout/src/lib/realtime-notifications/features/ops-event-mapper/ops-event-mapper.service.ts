import { Injectable } from '@nestjs/common';
import type {
  RealtimeCategory,
  RealtimeParams,
  RealtimePrimitive,
  RealtimeRoleCode,
  RealtimeSeverity,
  RealtimeTarget,
  RealtimeUiSyncPayload,
} from '@orca/shared';

import {
  sanitizeParamsForRole,
  sanitizeTargetPath,
  type EventMappingOutput,
  type MappedNotificationIntent,
  type MappedUiSyncIntent,
  type RealtimeEventMapperPort,
  type RealtimeMapperInput,
} from '../../shared';
import {
  OPS_EVENT_TOPICS,
  OPS_STATIC_TOPIC_SPECS,
  RECEIPT_REVIEW_RULES,
  SHIPMENT_STATUS_RULES,
  type OpsAudienceRole,
  type OpsEventTopic,
  type OpsTargetRule,
} from './ops-event-catalog';

const SUPPORTED_TOPICS: ReadonlySet<string> = new Set<string>(OPS_EVENT_TOPICS);

const EXCLUDED_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  'version',
  'schemaVersion',
  'eventId',
  'eventType',
  'recordedAt',
  'correlationId',
  'causationId',
]);

const CREDENTIAL_KEY_PATTERN = /(secret|token|password|apikey|privatekey)/i;
const STAFF_EXTRA_PII_PATTERN =
  /(contact|address|recipient|customer|buyer|value)/i;

interface ResolvedMappingPlan {
  readonly category: RealtimeCategory;
  readonly severity: RealtimeSeverity;
  readonly eventKey: string;
  readonly resourceType: string;
  readonly resourceIdKeys: readonly string[];
  readonly syncAreas: readonly string[];
  readonly defaultTargetPath: string;
  readonly receiptPathBase?: string;
  readonly status: string | null;
  readonly targets: readonly OpsTargetRule[];
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstPayloadString(
  payload: Readonly<Record<string, unknown>>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const candidate = nonEmptyString(payload[key]);
    if (candidate !== null) {
      return candidate;
    }
  }
  return null;
}

function extractRawParams(
  payload: Readonly<Record<string, unknown>>,
  targetRole: RealtimeRoleCode | null,
): Record<string, RealtimePrimitive> {
  const raw: Record<string, RealtimePrimitive> = {};
  const stripStaffPii = targetRole === 'WAREHOUSE_STAFF';

  for (const [key, value] of Object.entries(payload)) {
    if (EXCLUDED_PAYLOAD_KEYS.has(key) || CREDENTIAL_KEY_PATTERN.test(key)) {
      continue;
    }
    if (stripStaffPii && STAFF_EXTRA_PII_PATTERN.test(key)) {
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
      raw[key] = value;
    }
  }

  return raw;
}

function buildTarget(
  role: OpsAudienceRole,
  input: RealtimeMapperInput,
): RealtimeTarget | null {
  if (role === 'SELLER' || role === 'SELLER_OWNER') {
    const tenantId =
      nonEmptyString(input.tenantId) ??
      nonEmptyString(input.payload['tenantId']);
    if (!tenantId) {
      return null;
    }
    return {
      actorScope: 'TENANT',
      tenantId,
      targetRole: role === 'SELLER_OWNER' ? 'SELLER_OWNER' : null,
      warehouseId: null,
      recipientUserId: null,
    };
  }

  const warehouseId =
    nonEmptyString(input.warehouseId) ??
    nonEmptyString(input.payload['warehouseId']) ??
    null;

  return {
    actorScope: 'PLATFORM',
    tenantId: null,
    warehouseId,
    targetRole: role,
    recipientUserId: null,
  };
}

function buildDedupKey(
  topic: string,
  eventId: string,
  resourceId: string | null,
  occurredAt: string,
  target: RealtimeTarget,
): string {
  const roleSuffix =
    target.targetRole ??
    (target.actorScope === 'TENANT' ? 'TENANT' : 'PLATFORM');
  const idPart =
    nonEmptyString(eventId) ?? `${resourceId ?? 'event'}:${occurredAt}`;
  return `${topic}:${idPart}:${roleSuffix}`.slice(0, 320);
}

function encodeSafePathSegment(id: string): string | null {
  const trimmed = id.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    return null;
  }
  return encodeURIComponent(trimmed);
}

function resolveTargetPath(
  plan: ResolvedMappingPlan,
  rule: OpsTargetRule,
  receiptId: string | null,
): string {
  if (rule.targetPath) {
    return sanitizeTargetPath(rule.targetPath);
  }
  if (plan.receiptPathBase && receiptId) {
    const safeSegment = encodeSafePathSegment(receiptId);
    if (safeSegment) {
      return sanitizeTargetPath(`${plan.receiptPathBase}/${safeSegment}`);
    }
  }
  return sanitizeTargetPath(plan.defaultTargetPath);
}

function resolveReceiptReviewPlan(
  payload: Readonly<Record<string, unknown>>,
): ResolvedMappingPlan | null {
  const decisionRaw =
    firstPayloadString(payload, ['decision', 'action'])?.toUpperCase() ?? '';
  const decision =
    decisionRaw === 'APPROVE' || decisionRaw === 'APPROVED'
      ? 'APPROVE'
      : decisionRaw === 'RETURN' || decisionRaw === 'RETURNED'
        ? 'RETURN'
        : null;

  if (!decision) {
    return null;
  }

  const rule = RECEIPT_REVIEW_RULES[decision];
  return {
    category: 'INBOUND',
    severity: rule.severity,
    eventKey: rule.eventKey,
    resourceType: 'receipt',
    resourceIdKeys: ['receiptId', 'reviewId', 'asnId', 'id'],
    syncAreas: ['inbound.receipt'],
    defaultTargetPath: rule.defaultTargetPath,
    receiptPathBase: rule.receiptPathBase,
    status: rule.status,
    targets: rule.targets,
  };
}

function resolveShipmentStatusPlan(
  payload: Readonly<Record<string, unknown>>,
): ResolvedMappingPlan | null {
  const status = firstPayloadString(payload, [
    'status',
    'canonicalStatus',
  ])?.toUpperCase();
  if (!status) {
    return null;
  }
  const rule = SHIPMENT_STATUS_RULES[status];
  if (!rule) {
    return null;
  }
  return {
    category: 'SHIPMENT',
    severity: rule.severity,
    eventKey: rule.eventKey,
    resourceType: 'shipment',
    resourceIdKeys: ['shipmentId', 'orderId', 'fulfillmentOrderId', 'id'],
    syncAreas: ['shipments.tracking', 'outbound.orders'],
    defaultTargetPath: '/shipments',
    status,
    targets: rule.targets,
  };
}

function resolvePlan(
  topic: OpsEventTopic,
  payload: Readonly<Record<string, unknown>>,
): ResolvedMappingPlan | null {
  if (topic === 'receipt.reviewed') {
    return resolveReceiptReviewPlan(payload);
  }
  if (topic === 'shipment.status_changed') {
    return resolveShipmentStatusPlan(payload);
  }

  const spec = OPS_STATIC_TOPIC_SPECS[topic];
  const payloadStatus = firstPayloadString(payload, [
    'status',
    'canonicalStatus',
  ]);
  return {
    category: spec.category,
    severity: spec.severity,
    eventKey: spec.eventKey,
    resourceType: spec.resourceType,
    resourceIdKeys: spec.resourceIdKeys,
    syncAreas: spec.syncAreas,
    defaultTargetPath: spec.defaultTargetPath,
    receiptPathBase: spec.receiptPathBase,
    status: payloadStatus ?? spec.defaultStatus ?? null,
    targets: spec.targets,
  };
}

/**
 * Maps ORCA operational outbox events (Flows 1, 2, 3, 6, 7) into scoped in-app
 * notifications and live UI-sync signals with strict role/scope isolation and
 * financial/contact redaction for warehouse floor staff.
 */
@Injectable()
export class OpsEventMapperService implements RealtimeEventMapperPort {
  supports(topic: string): boolean {
    return SUPPORTED_TOPICS.has(topic);
  }

  map(input: RealtimeMapperInput): EventMappingOutput {
    if (!this.supports(input.topic)) {
      return { notifications: [], uiSyncs: [] };
    }

    const topic = input.topic as OpsEventTopic;
    const plan = resolvePlan(topic, input.payload);
    if (!plan) {
      return { notifications: [], uiSyncs: [] };
    }

    const resourceId = firstPayloadString(input.payload, plan.resourceIdKeys);
    const receiptId = firstPayloadString(input.payload, [
      'receiptId',
      'reviewId',
      'discrepancyId',
      'id',
    ]);
    const titleKey = `Notifications.events.${plan.eventKey}.title`;
    const bodyKey = `Notifications.events.${plan.eventKey}.body`;

    const uiSync: RealtimeUiSyncPayload = {
      topic: input.topic,
      syncAreas: [...plan.syncAreas],
      resourceType: plan.resourceType,
      resourceId,
      status: plan.status,
      occurredAt: input.occurredAt,
    };

    const notifications: MappedNotificationIntent[] = [];
    const uiSyncs: MappedUiSyncIntent[] = [];

    for (const rule of plan.targets) {
      const target = buildTarget(rule.role, input);
      if (!target) {
        continue;
      }

      const rawParams = extractRawParams(input.payload, target.targetRole);
      const params: RealtimeParams = sanitizeParamsForRole(
        rawParams,
        target.targetRole,
      );

      notifications.push({
        dedupKey: buildDedupKey(
          input.topic,
          input.eventId,
          resourceId,
          input.occurredAt,
          target,
        ),
        topic: input.topic,
        category: plan.category,
        severity: plan.severity,
        target,
        titleKey,
        bodyKey,
        params,
        targetPath: resolveTargetPath(plan, rule, receiptId),
        resourceType: plan.resourceType,
        resourceId,
        uiSync,
      });

      uiSyncs.push({
        target,
        uiSync,
      });
    }

    return { notifications, uiSyncs };
  }
}
