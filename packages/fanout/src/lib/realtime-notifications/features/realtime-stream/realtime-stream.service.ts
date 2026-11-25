import {
  Inject,
  Injectable,
  Optional,
  type MessageEvent,
} from '@nestjs/common';
import {
  RealtimeEventBusPort,
  type RealtimeBusMessage,
  type RealtimeNotificationPayload,
  type RealtimeTarget,
  type RealtimeUiSyncPayload,
} from '@orca/shared';
import { Observable, type Subscriber } from 'rxjs';

import {
  COLLECTIONS,
  isNotificationVisibleToPrincipal,
  REALTIME_CLOCK_TOKEN,
  REALTIME_PERSISTENCE_TOKEN,
  resolvePrincipalChannels,
  sanitizeParamsForRole,
  sanitizeTargetPath,
  type ContentPersistence,
  type RealtimeClockPort,
  type RealtimePrincipal,
} from '../../shared';

const DEFAULT_HEARTBEAT_MS = 25_000;

export interface OpenStreamOptions {
  readonly heartbeatMs?: number;
}

export interface SseConnectedData {
  readonly type: 'connected';
  readonly serverTime: string;
  readonly unreadCount: number;
}

export interface SseNotificationData {
  readonly type: 'notification';
  readonly notification: RealtimeNotificationPayload;
  readonly uiSync?: RealtimeUiSyncPayload;
}

export interface SseUiSyncData {
  readonly type: 'ui_sync';
  readonly uiSync: RealtimeUiSyncPayload;
}

export interface SseHeartbeatData {
  readonly type: 'heartbeat';
  readonly serverTime: string;
}

function resolveHeartbeatMs(requested?: number): number {
  if (
    typeof requested === 'number' &&
    Number.isFinite(requested) &&
    requested > 0
  ) {
    return requested;
  }
  return DEFAULT_HEARTBEAT_MS;
}

function isTargetVisibleToPrincipal(
  target: RealtimeTarget,
  principal: RealtimePrincipal,
): boolean {
  if (!principal.userId || principal.roles.length === 0) {
    return false;
  }
  if (target.actorScope !== principal.actorScope) {
    return false;
  }
  if (target.recipientUserId && target.recipientUserId !== principal.userId) {
    return false;
  }
  if (target.targetRole && !principal.roles.includes(target.targetRole)) {
    return false;
  }
  if (principal.actorScope === 'TENANT') {
    return (
      target.actorScope === 'TENANT' &&
      Boolean(principal.tenantId && target.tenantId === principal.tenantId)
    );
  }
  if (target.actorScope === 'PLATFORM') {
    return (
      !target.warehouseId || principal.warehouseIds.includes(target.warehouseId)
    );
  }
  return false;
}

function sanitizeNotificationForPrincipal(
  notification: RealtimeNotificationPayload,
  principal: RealtimePrincipal,
): RealtimeNotificationPayload {
  const isStaffOnly =
    principal.roles.length > 0 &&
    principal.roles.every((role) => role === 'WAREHOUSE_STAFF');
  const params = isStaffOnly
    ? sanitizeParamsForRole(notification.params, 'WAREHOUSE_STAFF')
    : notification.params;
  return {
    ...notification,
    params,
    targetPath: sanitizeTargetPath(notification.targetPath),
  };
}

@Injectable()
export class RealtimeStreamService {
  constructor(
    @Inject(REALTIME_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Inject(RealtimeEventBusPort)
    private readonly bus: RealtimeEventBusPort,
    @Optional()
    @Inject(REALTIME_CLOCK_TOKEN)
    private readonly clock?: RealtimeClockPort,
  ) {}

  openStream(
    principal: RealtimePrincipal,
    options?: OpenStreamOptions,
  ): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let closed = false;
      const channels = resolvePrincipalChannels(principal);

      const unsubscribeBus = this.bus.subscribeChannels(channels, (message) => {
        if (closed || subscriber.closed) {
          return;
        }
        this.handleBusMessage(message, principal, subscriber);
      });

      const heartbeatMs = resolveHeartbeatMs(options?.heartbeatMs);
      const heartbeatTimer = setInterval(() => {
        if (closed || subscriber.closed) {
          return;
        }
        const data: SseHeartbeatData = {
          type: 'heartbeat',
          serverTime: this.nowIso(),
        };
        subscriber.next({
          type: 'heartbeat',
          data,
        });
      }, heartbeatMs);

      void this.emitInitialConnected(principal, () => closed, subscriber);

      return () => {
        closed = true;
        clearInterval(heartbeatTimer);
        unsubscribeBus();
      };
    });
  }

  private nowIso(): string {
    return this.clock?.nowIso() ?? new Date().toISOString();
  }

  private async emitInitialConnected(
    principal: RealtimePrincipal,
    isClosed: () => boolean,
    subscriber: Subscriber<MessageEvent>,
  ): Promise<void> {
    try {
      const unreadCount = await this.computeUnreadCount(principal);
      if (isClosed() || subscriber.closed) {
        return;
      }
      const data: SseConnectedData = {
        type: 'connected',
        serverTime: this.nowIso(),
        unreadCount,
      };
      subscriber.next({
        type: 'connected',
        data,
      });
    } catch (error) {
      if (!isClosed() && !subscriber.closed) {
        subscriber.error(error);
      }
    }
  }

  private async computeUnreadCount(
    principal: RealtimePrincipal,
  ): Promise<number> {
    if (!principal.userId || principal.roles.length === 0) {
      return 0;
    }
    const [visibleDocs, userReads] = await Promise.all([
      this.persistence
        .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
        .findMany((doc) => isNotificationVisibleToPrincipal(doc, principal)),
      this.persistence
        .collection(COLLECTIONS.IN_APP_NOTIFICATION_READS)
        .findMany((read) => read.userId === principal.userId),
    ]);
    const readIds = new Set(userReads.map((read) => read.notificationId));
    let unreadCount = 0;
    for (const doc of visibleDocs) {
      if (!readIds.has(doc.id)) {
        unreadCount += 1;
      }
    }
    return unreadCount;
  }

  private handleBusMessage(
    message: RealtimeBusMessage,
    principal: RealtimePrincipal,
    subscriber: Subscriber<MessageEvent>,
  ): void {
    if (!isTargetVisibleToPrincipal(message.target, principal)) {
      return;
    }

    if (message.kind === 'notification') {
      const visibilityDoc = {
        actorScope: message.target.actorScope,
        tenantId:
          message.target.actorScope === 'TENANT'
            ? message.target.tenantId
            : null,
        warehouseId:
          message.target.actorScope === 'PLATFORM'
            ? message.target.warehouseId
            : null,
        targetRole: message.target.targetRole,
        recipientUserId: message.target.recipientUserId ?? null,
      };
      if (!isNotificationVisibleToPrincipal(visibilityDoc, principal)) {
        return;
      }
      const sanitizedNotification = sanitizeNotificationForPrincipal(
        message.notification,
        principal,
      );
      const data: SseNotificationData =
        message.uiSync !== undefined
          ? {
              type: 'notification',
              notification: sanitizedNotification,
              uiSync: message.uiSync,
            }
          : {
              type: 'notification',
              notification: sanitizedNotification,
            };
      subscriber.next({
        type: 'notification',
        data,
      });
      return;
    }

    if (message.kind === 'ui_sync') {
      const data: SseUiSyncData = {
        type: 'ui_sync',
        uiSync: message.uiSync,
      };
      subscriber.next({
        type: 'ui_sync',
        data,
      });
    }
  }
}
