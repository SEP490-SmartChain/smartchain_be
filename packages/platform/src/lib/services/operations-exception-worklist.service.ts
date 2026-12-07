import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import {
  WORKLIST_ITEM_STATUSES,
  WORKLIST_OPS_TYPES,
  WORKLIST_OWNERSHIPS,
  WORKLIST_OWNERSHIP_RELATIONS,
  WORKLIST_PRIMARY_ACTIONS,
  WORKLIST_SLA_REASONS,
  WORKLIST_SOURCES,
  WORKLIST_STATES,
  WORKLIST_WORKFLOW_STEPS,
  type ExceptionWorklistDto,
  type ExceptionWorklistItemDto,
  type ExceptionWorklistWarehouseDto,
  type WorklistItemStatus,
  type WorklistOpsType,
  type WorklistOwnership,
  type WorklistOwnershipRelation,
  type WorklistPrimaryAction,
  type WorklistSlaReason,
  type WorklistSource,
  type WorklistState,
  type WorklistWorkflowStep,
} from '../dto/operations-exception-worklist.dto';

const LOOSE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const COLLECTION_STATUSES = [
  'NOT_READY',
  'AVAILABLE',
  'UNAVAILABLE',
  'PARTIAL',
] as const;

export interface ExceptionWorklistQuery {
  readonly state?: WorklistState;
  readonly ownership?: WorklistOwnership;
  readonly warehouseId?: string;
  readonly source?: WorklistSource;
  readonly type?: WorklistOpsType;
  readonly reason?: WorklistSlaReason;
  readonly highlight?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface WorklistFilterCanonical {
  readonly state: WorklistState;
  readonly ownership: WorklistOwnership;
  readonly warehouseId: string | null;
  readonly source: WorklistSource | null;
  readonly type: WorklistOpsType | null;
  readonly reason: WorklistSlaReason | null;
}

export type WorklistCursorMode = 'PRIORITY' | 'RESOLVED';

export interface WorklistCursorToken {
  readonly v: 1;
  readonly f: string;
  readonly m: WorklistCursorMode;
  readonly tier: number | null;
  readonly primaryTs: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly id: string;
}

interface RawCursorAnchors {
  readonly primaryTs: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

function worklistError(
  code: string,
  message: string,
  category:
    | 'AUTHORIZATION'
    | 'VALIDATION'
    | 'DEPENDENCY_UNAVAILABLE' = 'VALIDATION',
  cause?: unknown,
): ApplicationError {
  return new ApplicationError({
    category,
    code: `OPERATIONS.${code}`,
    message,
    ...(cause === undefined ? {} : { cause }),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOneOf<const T extends readonly string[]>(
  value: unknown,
  allowed: T,
): value is T[number] {
  return typeof value === 'string' && allowed.includes(value);
}

function isValidIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ISO_TS_RE.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function toUtcIsoString(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function readString(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function readNullableString(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function readInteger(
  record: Record<string, unknown>,
  key: string,
  context: string,
): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function readNullableInteger(
  record: Record<string, unknown>,
  key: string,
  context: string,
): number | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function readBoolean(
  record: Record<string, unknown>,
  key: string,
  context: string,
): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function readEnum<const T extends readonly string[]>(
  record: Record<string, unknown>,
  key: string,
  allowed: T,
  context: string,
): T[number] {
  const value = record[key];
  if (!isOneOf(value, allowed)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function readNullableEnum<const T extends readonly string[]>(
  record: Record<string, unknown>,
  key: string,
  allowed: T,
  context: string,
): T[number] | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (!isOneOf(value, allowed)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      `Invalid ${context}.${key}.`,
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return value;
}

function parseWorklistItem(raw: unknown): {
  readonly item: ExceptionWorklistItemDto;
  readonly anchors: RawCursorAnchors;
} {
  if (!isRecord(raw)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      'Invalid worklist item payload.',
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  const rawActions = raw['actions'];
  if (!isRecord(rawActions)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      'Invalid worklist item actions.',
      'DEPENDENCY_UNAVAILABLE',
    );
  }

  const item: ExceptionWorklistItemDto = {
    id: readString(raw, 'id', 'item'),
    source: readEnum(raw, 'source', WORKLIST_SOURCES, 'item') as WorklistSource,
    hasOperationsDetail: readBoolean(raw, 'hasOperationsDetail', 'item'),
    type: readEnum(raw, 'type', WORKLIST_OPS_TYPES, 'item') as WorklistOpsType,
    reasonCode: readString(raw, 'reasonCode', 'item'),
    status: readEnum(
      raw,
      'status',
      WORKLIST_ITEM_STATUSES,
      'item',
    ) as WorklistItemStatus,
    priorityTier: readInteger(raw, 'priorityTier', 'item'),
    version: readInteger(raw, 'version', 'item'),
    reference: readString(raw, 'reference', 'item'),
    aggregateType: readString(raw, 'aggregateType', 'item'),
    aggregateId: readString(raw, 'aggregateId', 'item'),
    orderCode: readNullableString(raw, 'orderCode', 'item'),
    parcelNo: readNullableInteger(raw, 'parcelNo', 'item'),
    fulfillmentOrderId: readNullableString(raw, 'fulfillmentOrderId', 'item'),
    fulfillmentStatus: readNullableString(raw, 'fulfillmentStatus', 'item'),
    trackingNumber: readNullableString(raw, 'trackingNumber', 'item'),
    warehouseId: readNullableString(raw, 'warehouseId', 'item'),
    warehouseCode: readNullableString(raw, 'warehouseCode', 'item'),
    warehouseName: readNullableString(raw, 'warehouseName', 'item'),
    sellerId: readNullableString(raw, 'sellerId', 'item'),
    sellerName: readNullableString(raw, 'sellerName', 'item'),
    sourceStatus: readNullableString(raw, 'sourceStatus', 'item'),
    ownership: readEnum(
      raw,
      'ownership',
      WORKLIST_OWNERSHIP_RELATIONS,
      'item',
    ) as WorklistOwnershipRelation,
    isAssigned: readBoolean(raw, 'isAssigned', 'item'),
    isAssignedToMe: readBoolean(raw, 'isAssignedToMe', 'item'),
    hasAddressErrorEvidence: readBoolean(
      raw,
      'hasAddressErrorEvidence',
      'item',
    ),
    isLabelRetryScheduled: readBoolean(raw, 'isLabelRetryScheduled', 'item'),
    readyAt: readNullableString(raw, 'readyAt', 'item'),
    deadline: readNullableString(raw, 'deadline', 'item'),
    lastProgressAt: readNullableString(raw, 'lastProgressAt', 'item'),
    stallHours: readNullableInteger(raw, 'stallHours', 'item'),
    resolution: readNullableString(raw, 'resolution', 'item'),
    createdAt: readString(raw, 'createdAt', 'item'),
    updatedAt: readString(raw, 'updatedAt', 'item'),
    actions: {
      primaryKind: readEnum(
        rawActions,
        'primaryKind',
        WORKLIST_PRIMARY_ACTIONS,
        'item.actions',
      ) as WorklistPrimaryAction,
      workflowStep: readNullableEnum(
        rawActions,
        'workflowStep',
        WORKLIST_WORKFLOW_STEPS,
        'item.actions',
      ) as WorklistWorkflowStep | null,
      canCorrectAddress: readBoolean(
        rawActions,
        'canCorrectAddress',
        'item.actions',
      ),
      canClaimSla: readBoolean(rawActions, 'canClaimSla', 'item.actions'),
      canRetryLabel: readBoolean(rawActions, 'canRetryLabel', 'item.actions'),
      canManageOperations: readBoolean(
        rawActions,
        'canManageOperations',
        'item.actions',
      ),
    },
  };

  return {
    item,
    anchors: {
      primaryTs: readNullableString(raw, '_cursorPrimaryTsUs', 'item'),
      createdAt: readNullableString(raw, '_cursorCreatedAtUs', 'item'),
      updatedAt: readNullableString(raw, '_cursorUpdatedAtUs', 'item'),
    },
  };
}

function parseWarehouse(raw: unknown): ExceptionWorklistWarehouseDto {
  if (!isRecord(raw)) {
    throw worklistError(
      'WORKLIST_INVALID_PROJECTION',
      'Invalid warehouse option.',
      'DEPENDENCY_UNAVAILABLE',
    );
  }
  return {
    id: readString(raw, 'id', 'warehouse'),
    code: readString(raw, 'code', 'warehouse'),
    name: readString(raw, 'name', 'warehouse'),
  };
}

function extractSqlState(error: unknown): string | null {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2010'
  ) {
    const metaCode = error.meta?.['code'];
    return typeof metaCode === 'string' ? metaCode : null;
  }
  if (isRecord(error) && typeof error['code'] === 'string') {
    return error['code'];
  }
  return null;
}

export function worklistFilterFingerprint(
  filters: WorklistFilterCanonical,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        state: filters.state,
        ownership: filters.ownership,
        warehouseId: filters.warehouseId,
        source: filters.source,
        type: filters.type,
        reason: filters.reason,
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

export function encodeWorklistCursor(token: WorklistCursorToken): string {
  return Buffer.from(JSON.stringify(token), 'utf8').toString('base64url');
}

export function decodeWorklistCursor(
  raw: string,
  expectedFingerprint: string,
  expectedMode: WorklistCursorMode,
): WorklistCursorToken {
  let decoded: unknown;
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    decoded = JSON.parse(json) as unknown;
  } catch {
    throw worklistError(
      'INVALID_CURSOR',
      'The worklist cursor is invalid or does not match the current filters.',
    );
  }

  if (!isRecord(decoded)) {
    throw worklistError(
      'INVALID_CURSOR',
      'The worklist cursor is invalid or does not match the current filters.',
    );
  }

  const v = decoded['v'];
  const f = decoded['f'];
  const m = decoded['m'];
  const tier = decoded['tier'];
  const primaryTs = decoded['primaryTs'];
  const createdAt = decoded['createdAt'];
  const updatedAt = decoded['updatedAt'];
  const id = decoded['id'];

  if (
    v !== 1 ||
    f !== expectedFingerprint ||
    m !== expectedMode ||
    typeof id !== 'string' ||
    !LOOSE_UUID_RE.test(id)
  ) {
    throw worklistError(
      'INVALID_CURSOR',
      'The worklist cursor is invalid or does not match the current filters.',
    );
  }

  if (expectedMode === 'RESOLVED') {
    if (
      tier !== null ||
      primaryTs !== null ||
      createdAt !== null ||
      !isValidIsoTimestamp(updatedAt)
    ) {
      throw worklistError(
        'INVALID_CURSOR',
        'The worklist cursor is invalid or does not match the current filters.',
      );
    }
    return {
      v: 1,
      f,
      m: 'RESOLVED',
      tier: null,
      primaryTs: null,
      createdAt: null,
      updatedAt,
      id,
    };
  }

  if (
    typeof tier !== 'number' ||
    !Number.isInteger(tier) ||
    tier < 1 ||
    tier > 4
  ) {
    throw worklistError(
      'INVALID_CURSOR',
      'The worklist cursor is invalid or does not match the current filters.',
    );
  }

  if (tier < 4) {
    if (!isValidIsoTimestamp(primaryTs) || !isValidIsoTimestamp(createdAt)) {
      throw worklistError(
        'INVALID_CURSOR',
        'The worklist cursor is invalid or does not match the current filters.',
      );
    }
    if (updatedAt !== null && !isValidIsoTimestamp(updatedAt)) {
      throw worklistError(
        'INVALID_CURSOR',
        'The worklist cursor is invalid or does not match the current filters.',
      );
    }
    return {
      v: 1,
      f,
      m: 'PRIORITY',
      tier,
      primaryTs,
      createdAt,
      updatedAt: typeof updatedAt === 'string' ? updatedAt : null,
      id,
    };
  }

  if (
    (primaryTs !== null && !isValidIsoTimestamp(primaryTs)) ||
    (createdAt !== null && !isValidIsoTimestamp(createdAt)) ||
    !isValidIsoTimestamp(updatedAt)
  ) {
    throw worklistError(
      'INVALID_CURSOR',
      'The worklist cursor is invalid or does not match the current filters.',
    );
  }
  return {
    v: 1,
    f,
    m: 'PRIORITY',
    tier: 4,
    primaryTs: typeof primaryTs === 'string' ? primaryTs : null,
    createdAt: typeof createdAt === 'string' ? createdAt : null,
    updatedAt,
    id,
  };
}

@Injectable()
export class OperationsExceptionWorklistService {
  constructor(private readonly db: PrismaService) {}

  async list(
    context: OrcaDatabaseContext,
    query: ExceptionWorklistQuery = {},
  ): Promise<ExceptionWorklistDto> {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'exception.read'
    ) {
      throw worklistError(
        'FORBIDDEN',
        'Exception worklist read authority required.',
        'AUTHORIZATION',
      );
    }

    const state: WorklistState = query.state ?? 'ACTIVE';
    const ownership: WorklistOwnership = query.ownership ?? 'ALL';
    const limit = query.limit ?? 50;
    const warehouseId = query.warehouseId?.trim() || null;
    const source = query.source ?? null;
    const type = query.type ?? null;
    const reason = query.reason ?? null;
    const highlight = query.highlight?.trim() || null;

    if (!isOneOf(state, WORKLIST_STATES)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Invalid worklist state filter.',
      );
    }
    if (!isOneOf(ownership, WORKLIST_OWNERSHIPS)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Invalid worklist ownership filter.',
      );
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Limit must be an integer between 1 and 50.',
      );
    }
    if (source !== null && !isOneOf(source, WORKLIST_SOURCES)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Invalid worklist source filter.',
      );
    }
    if (type !== null && !isOneOf(type, WORKLIST_OPS_TYPES)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Invalid worklist type filter.',
      );
    }
    if (reason !== null && !isOneOf(reason, WORKLIST_SLA_REASONS)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Invalid worklist reason filter.',
      );
    }
    if (warehouseId !== null && !LOOSE_UUID_RE.test(warehouseId)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'warehouseId must be a valid UUID.',
      );
    }
    if (highlight !== null && !LOOSE_UUID_RE.test(highlight)) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'highlight must be a valid UUID.',
      );
    }
    if (
      (source === 'SLA' && type !== null) ||
      (source === 'OPERATIONS' && reason !== null) ||
      (type !== null && reason !== null)
    ) {
      throw worklistError(
        'INVALID_WORKLIST_FILTER',
        'Source filter is incompatible with the selected sub-filter.',
      );
    }

    const fingerprint = worklistFilterFingerprint({
      state,
      ownership,
      warehouseId: warehouseId?.toLowerCase() ?? null,
      source,
      type,
      reason,
    });
    const mode: WorklistCursorMode =
      state === 'RESOLVED' ? 'RESOLVED' : 'PRIORITY';
    const cursor = query.cursor
      ? decodeWorklistCursor(query.cursor, fingerprint, mode)
      : null;

    let rawResult: unknown;
    try {
      const rows = await this.db.withOrcaActor(
        context,
        (tx) =>
          tx.$queryRaw<{ data: unknown }[]>`
          SELECT public.orca_exception_worklist(
            ${state}::text,
            ${ownership}::text,
            ${warehouseId}::uuid,
            ${source}::text,
            ${type}::text,
            ${reason}::text,
            ${highlight}::uuid,
            ${limit}::integer,
            ${cursor?.m ?? null}::text,
            ${cursor?.tier ?? null}::integer,
            ${cursor?.primaryTs ?? null}::timestamptz,
            ${cursor?.createdAt ?? null}::timestamptz,
            ${cursor?.updatedAt ?? null}::timestamptz,
            ${cursor?.id ?? null}::uuid
          ) AS data
        `,
      );
      rawResult = rows[0]?.data;
    } catch (error) {
      const sqlState = extractSqlState(error);
      if (sqlState === '42501') {
        throw worklistError(
          'FORBIDDEN',
          'Exception worklist read authority required.',
          'AUTHORIZATION',
          error,
        );
      }
      if (sqlState === '22023') {
        throw worklistError(
          'INVALID_WORKLIST_FILTER',
          'Invalid worklist filter or cursor.',
          'VALIDATION',
          error,
        );
      }
      throw error;
    }

    if (!isRecord(rawResult)) {
      throw worklistError(
        'WORKLIST_INVALID_PROJECTION',
        'Worklist projection returned an unexpected payload.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }

    const rawItems = rawResult['items'];
    if (!Array.isArray(rawItems)) {
      throw worklistError(
        'WORKLIST_INVALID_PROJECTION',
        'Worklist projection items must be an array.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }

    const parsedItems = rawItems.map(parseWorklistItem);
    const items = parsedItems.map((entry) => entry.item);
    const hasNext = readBoolean(rawResult, 'hasNext', 'worklist');

    let nextCursor: string | null = null;
    if (hasNext && parsedItems.length > 0) {
      const last = parsedItems[parsedItems.length - 1];
      if (!last) {
        throw worklistError(
          'WORKLIST_INVALID_PROJECTION',
          'Missing tail item for nextCursor.',
          'DEPENDENCY_UNAVAILABLE',
        );
      }
      const { item, anchors } = last;
      if (mode === 'RESOLVED') {
        if (!isValidIsoTimestamp(anchors.updatedAt)) {
          throw worklistError(
            'WORKLIST_INVALID_PROJECTION',
            'Missing resolved cursor timestamp.',
            'DEPENDENCY_UNAVAILABLE',
          );
        }
        nextCursor = encodeWorklistCursor({
          v: 1,
          f: fingerprint,
          m: 'RESOLVED',
          tier: null,
          primaryTs: null,
          createdAt: null,
          updatedAt: anchors.updatedAt,
          id: item.id,
        });
      } else if (item.priorityTier < 4) {
        if (
          !isValidIsoTimestamp(anchors.primaryTs) ||
          !isValidIsoTimestamp(anchors.createdAt)
        ) {
          throw worklistError(
            'WORKLIST_INVALID_PROJECTION',
            'Missing priority cursor timestamps.',
            'DEPENDENCY_UNAVAILABLE',
          );
        }
        nextCursor = encodeWorklistCursor({
          v: 1,
          f: fingerprint,
          m: 'PRIORITY',
          tier: item.priorityTier,
          primaryTs: anchors.primaryTs,
          createdAt: anchors.createdAt,
          updatedAt: isValidIsoTimestamp(anchors.updatedAt)
            ? anchors.updatedAt
            : null,
          id: item.id,
        });
      } else {
        if (!isValidIsoTimestamp(anchors.updatedAt)) {
          throw worklistError(
            'WORKLIST_INVALID_PROJECTION',
            'Missing resolved-tier cursor timestamp.',
            'DEPENDENCY_UNAVAILABLE',
          );
        }
        nextCursor = encodeWorklistCursor({
          v: 1,
          f: fingerprint,
          m: 'PRIORITY',
          tier: 4,
          primaryTs: isValidIsoTimestamp(anchors.primaryTs)
            ? anchors.primaryTs
            : null,
          createdAt: isValidIsoTimestamp(anchors.createdAt)
            ? anchors.createdAt
            : null,
          updatedAt: anchors.updatedAt,
          id: item.id,
        });
      }
    }

    const rawCounts = rawResult['counts'];
    if (!isRecord(rawCounts)) {
      throw worklistError(
        'WORKLIST_INVALID_PROJECTION',
        'Invalid worklist counts payload.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }

    const rawWarehouses = rawResult['warehouses'];
    if (!Array.isArray(rawWarehouses)) {
      throw worklistError(
        'WORKLIST_INVALID_PROJECTION',
        'Invalid worklist warehouses payload.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }

    const rawCollection =
      rawResult['collection'] === null
        ? {
            status: 'NOT_READY',
            queuesScanned: 0,
            checkedAt: null,
            lastSuccessAt: null,
          }
        : rawResult['collection'];
    if (!isRecord(rawCollection)) {
      throw worklistError(
        'WORKLIST_INVALID_PROJECTION',
        'Invalid worklist collection payload.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }

    const rawFocused = rawResult['focusedItem'];
    const focusedItem =
      rawFocused === null || rawFocused === undefined
        ? null
        : parseWorklistItem(rawFocused).item;

    return {
      items,
      nextCursor,
      counts: {
        all: readInteger(rawCounts, 'all', 'counts'),
        mine: readInteger(rawCounts, 'mine', 'counts'),
        unassigned: readInteger(rawCounts, 'unassigned', 'counts'),
      },
      warehouses: rawWarehouses.map(parseWarehouse),
      collection: {
        status: readEnum(
          rawCollection,
          'status',
          COLLECTION_STATUSES,
          'collection',
        ),
        queuesScanned: readInteger(
          rawCollection,
          'queuesScanned',
          'collection',
        ),
        checkedAt: toUtcIsoString(rawCollection['checkedAt']),
        lastSuccessAt: toUtcIsoString(rawCollection['lastSuccessAt']),
      },
      focusedItem,
    };
  }
}
