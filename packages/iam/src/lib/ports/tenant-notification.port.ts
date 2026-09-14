export interface TenantStatusNotificationParams {
  readonly toEmail: string;
  readonly tenantName: string;
  readonly tenantId: string;
  readonly status: 'ACTIVE' | 'SUSPENDED';
  readonly reason: string;
  readonly internalNote?: string;
}

export abstract class TenantNotificationPort {
  abstract notifyStatusChanged(
    params: TenantStatusNotificationParams,
  ): Promise<void>;
}
