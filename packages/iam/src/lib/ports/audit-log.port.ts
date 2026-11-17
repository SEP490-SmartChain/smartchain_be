export interface AuditLogEntry {
  readonly tenantId: string | null;
  readonly ownerScope?: 'TENANT' | 'PLATFORM';
  readonly userId: string;
  readonly entityType:
    | 'tenant'
    | 'user'
    | 'api_key'
    | 'platform_user'
    | 'tariff';
  readonly entityId: string;
  readonly action:
    | 'TENANT_SUSPENDED'
    | 'TENANT_UNSUSPENDED'
    | 'IAM_STAFF_INVITED'
    | 'IAM_STAFF_LOCKED'
    | 'IAM_STAFF_UNLOCKED'
    | 'WORKSPACE_SETTINGS_UPDATED'
    | 'IAM_STAFF_PROFILE_UPDATED'
    | 'IAM_STAFF_WAREHOUSES_ASSIGNED'
    | 'IAM_API_KEY_ISSUED'
    | 'IAM_API_KEY_REVOKED'
    | 'TARIFF_CHANGED'
    | 'IAM_GOOGLE_LINKED'
    | 'IAM_GOOGLE_INVITATION_ACCEPTED'
    | 'IAM_GOOGLE_BUSINESS_REGISTERED';
  readonly before: Record<string, unknown>;
  readonly after: Record<string, unknown>;
  readonly ip?: string;
  readonly outboxEventId?: string;
}

export abstract class AuditLogPort {
  /**
   * Persists an immutable audit log entry.
   * Implementation must retry on transient failures and ensure durability.
   */
  abstract record(entry: AuditLogEntry): Promise<void>;
}
