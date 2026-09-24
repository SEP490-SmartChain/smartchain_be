import type { CursorPaginatedData } from '@smartchain/shared';

/** Một dòng màn "View Active Reservation" (SRS Report 3 §3.10.2). */
export interface ActiveReservation {
  readonly id: string;
  readonly fulfillmentOrderId: string;
  /** `orders.external_order_code` — FE ghép với `fulfillmentSequenceNo` thành `DH1234-1`. */
  readonly parentOrderCode: string;
  readonly fulfillmentSequenceNo: number;
  readonly productId: string;
  readonly sku: string;
  readonly productName: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly warehouseName: string;
  readonly qty: number;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  /** Số giây còn lại tại thời điểm server trả response; FE đếm ngược từ đây. */
  readonly ttlRemainingSeconds: number;
}

export type ActiveReservationPage = CursorPaginatedData<ActiveReservation>;

export interface ActiveReservationListFilter {
  readonly limit: number;
  readonly cursor?: string;
  readonly fulfillmentOrderId?: string;
}

export interface ReservationSummary {
  readonly activeReservations: number;
}

/** Lý do nhả hàng. Caller mới (job TTL, huỷ đơn, lỗi dispatch) bổ sung giá trị của mình. */
export type ReservationReleaseReason = 'MANUAL';

export interface ReleaseReservationsCommand {
  readonly tenantId: string;
  readonly fulfillmentOrderId: string;
  readonly actorUserId: string;
  readonly reason: ReservationReleaseReason;
  readonly now: Date;
}

export interface ReleasedReservation {
  readonly reservationId: string;
  readonly productId: string;
  readonly warehouseId: string;
  readonly qty: number;
  readonly onHandQtyAfter: number;
  readonly reservedQtyAfter: number;
  readonly availableQtyAfter: number;
}

export type ReleaseReservationsOutcome =
  | {
      readonly status: 'RELEASED';
      readonly releasedReservations: readonly ReleasedReservation[];
    }
  | { readonly status: 'NOT_FOUND' }
  | { readonly status: 'NOT_ACTIVE' };

export interface ReleaseFulfillmentOrderReservationsInput {
  readonly tenantId: string;
  readonly fulfillmentOrderId: string;
  readonly actorUserId: string;
}

export interface ReleaseReservationsResult {
  readonly fulfillmentOrderId: string;
  readonly releasedReservations: readonly ReleasedReservation[];
}

export const RESERVATIONS_RELEASED_EVENT_TYPE =
  'inventory.reservations_released';
export const RESERVATIONS_RELEASED_EVENT_VERSION = 1;

/** Payload outbox khi nhả hàng: dấu vết "ai nhả" và tín hiệu cho orders/allocation. */
export interface ReservationsReleasedEventV1 {
  readonly version: typeof RESERVATIONS_RELEASED_EVENT_VERSION;
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly fulfillmentOrderId: string;
  readonly reason: ReservationReleaseReason;
  readonly reservations: ReadonlyArray<{
    readonly reservationId: string;
    readonly productId: string;
    readonly warehouseId: string;
    readonly qty: number;
  }>;
  readonly timestamp: string;
}
