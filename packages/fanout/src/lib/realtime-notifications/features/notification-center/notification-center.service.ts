import { Inject, Injectable, Optional } from '@nestjs/common';

import { RealtimeEventBusPort } from '@orca/shared';

import {
  COLLECTIONS,
  REALTIME_CLOCK_TOKEN,
  REALTIME_PERSISTENCE_TOKEN,
  RealtimeDomainError,
  isNotificationVisibleToPrincipal,
  toNotificationDto,
  type ContentPersistence,
  type InAppNotificationDoc,
  type InAppNotificationReadDoc,
  type NotificationListQueryDto,
  type NotificationListResponseDto,
  type NotificationReadAllResponseDto,
  type NotificationReadResponseDto,
  type RealtimeClockPort,
  type RealtimePrincipal,
  type UnreadCountResponseDto,
} from '../../shared';
import { isRealtimeCategory } from './notification-center.dto';

const DEFAULT_LIST_LIMIT = 20;
const MIN_LIST_LIMIT = 1;
const MAX_LIST_LIMIT = 100;
const MAX_CURSOR_LENGTH = 512;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

interface DecodedNotificationCursor {
  readonly createdAt: string;
  readonly id: string;
}

function assertValidPrincipal(principal: RealtimePrincipal): void {
  if (!principal || typeof principal !== 'object' || !principal.userId) {
    throw new RealtimeDomainError(
      401,
      'REALTIME.UNAUTHENTICATED',
      'Authentication required.',
    );
  }
  if (
    principal.actorScope !== 'TENANT' &&
    principal.actorScope !== 'PLATFORM'
  ) {
    throw new RealtimeDomainError(
      403,
      'REALTIME.FORBIDDEN',
      'Invalid actor scope.',
    );
  }
}

function compareStringsDesc(a: string, b: string): number {
  if (a === b) return 0;
  return b < a ? -1 : 1;
}

function compareNotificationsDesc(
  a: Pick<InAppNotificationDoc, 'createdAt' | 'id'>,
  b: Pick<InAppNotificationDoc, 'createdAt' | 'id'>,
): number {
  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeB - timeA;
  }
  const createdCmp = compareStringsDesc(a.createdAt, b.createdAt);
  if (createdCmp !== 0) {
    return createdCmp;
  }
  return compareStringsDesc(a.id, b.id);
}

function encodeNotificationCursor(
  doc: Pick<InAppNotificationDoc, 'createdAt' | 'id'>,
): string {
  return Buffer.from(
    JSON.stringify({ v: 1, createdAt: doc.createdAt, id: doc.id }),
    'utf8',
  ).toString('base64url');
}

function decodeNotificationCursor(raw: string): DecodedNotificationCursor {
  if (
    raw.length === 0 ||
    raw.length > MAX_CURSOR_LENGTH ||
    !BASE64URL_PATTERN.test(raw)
  ) {
    throw new RealtimeDomainError(
      400,
      'REALTIME.INVALID_QUERY',
      'Invalid pagination cursor.',
    );
  }
  let parsed: unknown;
  try {
    const jsonText = Buffer.from(raw, 'base64url').toString('utf8');
    parsed = JSON.parse(jsonText);
  } catch {
    throw new RealtimeDomainError(
      400,
      'REALTIME.INVALID_QUERY',
      'Invalid pagination cursor.',
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new RealtimeDomainError(
      400,
      'REALTIME.INVALID_QUERY',
      'Invalid pagination cursor.',
    );
  }
  const candidate = parsed as Record<string, unknown>;
  const version = candidate['v'];
  const createdAt = candidate['createdAt'];
  const id = candidate['id'];
  if (
    version !== 1 ||
    typeof createdAt !== 'string' ||
    createdAt.length === 0 ||
    Number.isNaN(Date.parse(createdAt)) ||
    typeof id !== 'string' ||
    !UUID_PATTERN.test(id)
  ) {
    throw new RealtimeDomainError(
      400,
      'REALTIME.INVALID_QUERY',
      'Invalid pagination cursor.',
    );
  }
  return { createdAt, id };
}

/**
 * C03 — Notification Center application service.
 *
 * Enforces strict tenant/warehouse/role/recipient isolation via
 * `isNotificationVisibleToPrincipal`, per-user read receipts in
 * `in_app_notification_reads`, role-based parameter redaction, and
 * deterministic keyset cursor pagination ordered `(createdAt DESC, id DESC)`.
 */
@Injectable()
export class NotificationCenterService {
  constructor(
    @Inject(REALTIME_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Optional() @Inject(RealtimeEventBusPort) _bus?: RealtimeEventBusPort,
    @Optional()
    @Inject(REALTIME_CLOCK_TOKEN)
    private readonly clock?: RealtimeClockPort,
  ) {}

  async getUnreadCount(
    principal: RealtimePrincipal,
  ): Promise<UnreadCountResponseDto> {
    assertValidPrincipal(principal);
    const { visible, readMap } = await this.loadVisibleAndReads(
      this.persistence,
      principal,
    );
    return {
      unreadCount: this.countUnread(visible, readMap),
    };
  }

  async list(
    principal: RealtimePrincipal,
    query: NotificationListQueryDto = {},
  ): Promise<NotificationListResponseDto> {
    assertValidPrincipal(principal);
    if (!query || typeof query !== 'object' || Array.isArray(query)) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'Invalid notification query parameters.',
      );
    }

    const limit = query.limit ?? DEFAULT_LIST_LIMIT;
    if (
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < MIN_LIST_LIMIT ||
      limit > MAX_LIST_LIMIT
    ) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        `limit must be an integer between ${MIN_LIST_LIMIT} and ${MAX_LIST_LIMIT}.`,
      );
    }

    if (
      query.unreadOnly !== undefined &&
      typeof query.unreadOnly !== 'boolean'
    ) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'unreadOnly must be a boolean.',
      );
    }
    const unreadOnly = query.unreadOnly ?? false;

    if (query.category !== undefined && !isRealtimeCategory(query.category)) {
      throw new RealtimeDomainError(
        400,
        'REALTIME.INVALID_QUERY',
        'category is invalid.',
      );
    }

    let decodedCursor: DecodedNotificationCursor | null = null;
    if (query.cursor !== undefined) {
      if (typeof query.cursor !== 'string') {
        throw new RealtimeDomainError(
          400,
          'REALTIME.INVALID_QUERY',
          'Invalid pagination cursor.',
        );
      }
      decodedCursor = decodeNotificationCursor(query.cursor);
    }

    const { visible, readMap } = await this.loadVisibleAndReads(
      this.persistence,
      principal,
    );
    const unreadCount = this.countUnread(visible, readMap);

    const filtered = visible
      .filter((doc) => {
        if (query.category !== undefined && doc.category !== query.category) {
          return false;
        }
        if (unreadOnly && readMap.has(doc.id)) {
          return false;
        }
        return true;
      })
      .sort(compareNotificationsDesc);

    const afterCursor = decodedCursor
      ? filtered.filter(
          (doc) => compareNotificationsDesc(doc, decodedCursor) > 0,
        )
      : filtered;

    const pageDocs = afterCursor.slice(0, limit);
    const hasNext = afterCursor.length > limit;
    const lastDoc = pageDocs[pageDocs.length - 1];
    const nextCursor =
      hasNext && lastDoc ? encodeNotificationCursor(lastDoc) : null;

    const items = pageDocs.map((doc) =>
      toNotificationDto(doc, readMap.get(doc.id) ?? null, principal.roles),
    );

    return {
      items,
      unreadCount,
      pagination: {
        limit,
        hasNext,
        nextCursor,
      },
    };
  }

  async markRead(
    principal: RealtimePrincipal,
    id: string,
  ): Promise<NotificationReadResponseDto> {
    assertValidPrincipal(principal);
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
      throw new RealtimeDomainError(
        404,
        'REALTIME.NOTIFICATION_NOT_FOUND',
        'Notification not found.',
      );
    }

    const doc = await this.persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
      .findById(id);
    if (!doc || !isNotificationVisibleToPrincipal(doc, principal)) {
      throw new RealtimeDomainError(
        404,
        'REALTIME.NOTIFICATION_NOT_FOUND',
        'Notification not found.',
      );
    }

    const readAt = await this.persistence.runInTransaction(
      `in-app-read:${principal.userId}:${id}`,
      async (tx) => {
        const readsCol = tx.collection(COLLECTIONS.IN_APP_NOTIFICATION_READS);
        const existing = await readsCol.findOne(
          (read) =>
            read.notificationId === id && read.userId === principal.userId,
        );
        if (existing) {
          return existing.readAt;
        }
        const readDoc: InAppNotificationReadDoc = {
          id: `${id}:${principal.userId}`,
          notificationId: id,
          userId: principal.userId,
          readAt: this.nowIso(),
        };
        const inserted = await readsCol.insertIfAbsent(readDoc);
        return inserted.readAt;
      },
    );

    const { unreadCount } = await this.getUnreadCount(principal);
    return {
      id: doc.id,
      readAt,
      unreadCount,
    };
  }

  async markAllRead(
    principal: RealtimePrincipal,
    beforeIso?: string,
  ): Promise<NotificationReadAllResponseDto> {
    assertValidPrincipal(principal);
    let cutoffMs: number | undefined;
    if (beforeIso !== undefined) {
      if (typeof beforeIso !== 'string' || beforeIso.trim().length === 0) {
        throw new RealtimeDomainError(
          400,
          'REALTIME.INVALID_PAYLOAD',
          'beforeIso must be a valid ISO-8601 timestamp.',
        );
      }
      cutoffMs = Date.parse(beforeIso);
      if (Number.isNaN(cutoffMs)) {
        throw new RealtimeDomainError(
          400,
          'REALTIME.INVALID_PAYLOAD',
          'beforeIso must be a valid ISO-8601 timestamp.',
        );
      }
    }

    return this.persistence.runInTransaction(
      `in-app-read-all:${principal.userId}`,
      async (tx) => {
        const { visible, readMap } = await this.loadVisibleAndReads(
          tx,
          principal,
        );
        const readsCol = tx.collection(COLLECTIONS.IN_APP_NOTIFICATION_READS);
        const nowIso = this.nowIso();

        let markedCount = 0;
        for (const doc of visible) {
          if (readMap.has(doc.id)) {
            continue;
          }
          if (cutoffMs !== undefined) {
            const docMs = Date.parse(doc.createdAt);
            if (Number.isFinite(docMs) && docMs > cutoffMs) {
              continue;
            }
          }
          const saved = await readsCol.insertIfAbsent({
            id: `${doc.id}:${principal.userId}`,
            notificationId: doc.id,
            userId: principal.userId,
            readAt: nowIso,
          });
          readMap.set(doc.id, saved.readAt);
          markedCount += 1;
        }

        return {
          markedCount,
          unreadCount: this.countUnread(visible, readMap),
        };
      },
    );
  }

  private nowIso(): string {
    return this.clock ? this.clock.nowIso() : new Date().toISOString();
  }

  private async loadVisibleAndReads(
    persistence: ContentPersistence,
    principal: RealtimePrincipal,
  ): Promise<{
    readonly visible: readonly InAppNotificationDoc[];
    readonly readMap: Map<string, string>;
  }> {
    const visible = await persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
      .findMany((doc) => isNotificationVisibleToPrincipal(doc, principal));
    const reads = await persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATION_READS)
      .findMany((read) => read.userId === principal.userId);
    const readMap = new Map<string, string>();
    for (const read of reads) {
      readMap.set(read.notificationId, read.readAt);
    }
    return { visible, readMap };
  }

  private countUnread(
    visible: readonly InAppNotificationDoc[],
    readMap: ReadonlyMap<string, string>,
  ): number {
    let unread = 0;
    for (const doc of visible) {
      if (!readMap.has(doc.id)) {
        unread += 1;
      }
    }
    return unread;
  }
}
