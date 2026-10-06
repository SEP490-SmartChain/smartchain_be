import type { OrcaRlsContext } from '@smartchain/db';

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
    context: OrcaRlsContext,
  ): Promise<ActiveReservationPage>;

  abstract summarize(
    tenantId: string,
    now: Date,
    context: OrcaRlsContext,
  ): Promise<ReservationSummary>;

  /**
   * Nhả mọi reservation `ACTIVE` còn hạn của một đơn con trong MỘT transaction: claim có điều
   * kiện, trừ `reserved_qty` nguyên tử, ghi ledger `RELEASE` và một outbox event. `context` là
   * principal đã xác thực (`inventory.update`); RLS chỉ cho role kho có assignment ghi tồn.
   */
  abstract releaseActiveForFulfillmentOrder(
    command: ReleaseReservationsCommand,
    context: OrcaRlsContext,
  ): Promise<ReleaseReservationsOutcome>;
}
