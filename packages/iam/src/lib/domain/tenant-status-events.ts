export const TENANT_STATUS_CHANGED_EVENT_VERSION = '1.0';

/**
 * Canonical typed contract for tenant suspension/restoration outbox events.
 * Guarantees schema consistency between event producer (TenantManagementRepository)
 * and event consumer (TenantOutboxConsumerService).
 */
export interface TenantStatusChangedEventV1 {
  readonly version: '1.0';
  readonly tenantId: string;
  readonly beforeStatus: string;
  readonly afterStatus: string;
  readonly actorUserId: string;
  readonly actorEmail: string;
  readonly reason?: string;
  readonly internalNote?: string | null;
  readonly restorationReason?: string;
  readonly requestId?: string;
  readonly ip?: string;
  readonly timestamp: string;
}
