export type RealtimeActorScope = 'TENANT' | 'PLATFORM';

export type RealtimeRoleCode =
  | 'SELLER_OWNER'
  | 'SELLER_STAFF'
  | 'WAREHOUSE_MANAGER'
  | 'WAREHOUSE_STAFF'
  | 'OPS_DISPATCHER'
  | 'ORCA_ACCOUNTANT'
  | 'ORCA_ADMIN';

export type RealtimeSeverity = 'INFO' | 'SUCCESS' | 'WARNING' | 'CRITICAL';

export type RealtimeCategory =
  | 'INBOUND'
  | 'OUTBOUND'
  | 'SHIPMENT'
  | 'INVENTORY'
  | 'ORDER'
  | 'COMMERCIAL'
  | 'FINANCE'
  | 'CLAIM'
  | 'SYSTEM';

export type RealtimeWakeupTopic =
  | 'asn_receipt_notification'
  | 'commercial_signnow'
  | 'commercial_activation'
  | 'outbox_realtime'
  | 'order_outbox'
  | 'allocation_relay'
  | 'pick_wave'
  | 'dispatch_relay';

export type RealtimePrimitive = string | number | boolean | null;
export type RealtimeParams = Readonly<Record<string, RealtimePrimitive>>;

export type RealtimeTarget =
  | {
      readonly actorScope: 'TENANT';
      readonly tenantId: string;
      readonly targetRole: 'SELLER_OWNER' | 'SELLER_STAFF' | null;
      readonly recipientUserId?: string | null;
      readonly warehouseId?: null;
    }
  | {
      readonly actorScope: 'PLATFORM';
      readonly tenantId?: null;
      readonly warehouseId: string | null;
      readonly targetRole:
        | 'WAREHOUSE_MANAGER'
        | 'WAREHOUSE_STAFF'
        | 'OPS_DISPATCHER'
        | 'ORCA_ACCOUNTANT'
        | 'ORCA_ADMIN'
        | null;
      readonly recipientUserId?: string | null;
    };

export interface RealtimeNotificationPayload {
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

export interface RealtimeUiSyncPayload {
  readonly topic: string;
  readonly syncAreas: readonly string[];
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly status?: string | null;
  readonly occurredAt: string;
  readonly meta?: RealtimeParams;
}

export type RealtimeBusMessage =
  | {
      readonly kind: 'notification';
      readonly target: RealtimeTarget;
      readonly notification: RealtimeNotificationPayload;
      readonly uiSync?: RealtimeUiSyncPayload;
    }
  | {
      readonly kind: 'ui_sync';
      readonly target: RealtimeTarget;
      readonly uiSync: RealtimeUiSyncPayload;
    };

export interface RealtimeDomainSignal {
  readonly dedupKey: string;
  readonly topic: string;
  readonly tenantId?: string | null;
  readonly warehouseId?: string | null;
  readonly recipientUserId?: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly occurredAt?: string;
}

export const REALTIME_EVENT_BUS_PORT = Symbol('REALTIME_EVENT_BUS_PORT');

/**
 * Shared port across all ORCA domain packages so producers can emit realtime
 * notifications and worker wakeups without violating Nx module boundaries.
 */
export abstract class RealtimeEventBusPort {
  abstract publishMessage(message: RealtimeBusMessage): Promise<void>;
  abstract emitDomainSignal(signal: RealtimeDomainSignal): Promise<void>;
  abstract publishWakeup(topic: RealtimeWakeupTopic): Promise<void>;
  abstract subscribeChannels(
    channels: readonly string[],
    handler: (message: RealtimeBusMessage) => void,
  ): () => void;
  abstract subscribeWakeup(
    topic: RealtimeWakeupTopic,
    handler: () => void,
  ): () => void;
}
