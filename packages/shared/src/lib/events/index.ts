/**
 * Hợp đồng domain event dùng chung. `fanout` chỉ biết tới các kiểu ở đây,
 * nhờ vậy phát được sự kiện mới mà không phải sửa `fanout`.
 */
export * from './package-packed.event';

export interface DomainEvent<TPayload = unknown> {
  readonly eventId: string;
  readonly eventType: string;
  readonly tenantId: string;
  readonly occurredAt: string;
  readonly payload: TPayload;
}

export * from './shipment-events';
export * from './inventory-alert-events';
export * from './outbound-events';
export * from './asn-received-events';

export * from './return-notice-events';

export * from './seller-notification-events';
export * from './stock-availability-events';
