import type {
  ActiveReservationListFilter,
  ActiveReservationPage,
  ReleaseReservationsCommand,
  ReleaseReservationsOutcome,
  ReservationSummary,
} from '../domain/inventory-reservation.types';

export abstract class InventoryReservationRepository {
  /** Read model SRS §3.10.2: reservation `ACTIVE` còn hạn, sắp hết hạn lên trước. */
  abstract list(
    tenantId: string,
    filter: ActiveReservationListFilter,
    now: Date,
  ): Promise<ActiveReservationPage>;

  abstract summarize(tenantId: string, now: Date): Promise<ReservationSummary>;

  /**
   * Nhả mọi reservation `ACTIVE` còn hạn của một đơn con trong MỘT transaction: claim có điều
   * kiện, trừ `reserved_qty` nguyên tử, ghi ledger `RELEASE` và một outbox event.
   */
  abstract releaseActiveForFulfillmentOrder(
    command: ReleaseReservationsCommand,
  ): Promise<ReleaseReservationsOutcome>;
}
