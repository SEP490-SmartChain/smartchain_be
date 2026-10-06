import { Injectable } from '@nestjs/common';
import type { OrcaRlsContext } from '@smartchain/db';

import { InventoryClock } from '../adapters/inventory-clock';
import {
  reservationNotActive,
  reservationNotFound,
} from '../domain/inventory-reservation.errors';
import type {
  ActiveReservationListFilter,
  ActiveReservationPage,
  ReleaseFulfillmentOrderReservationsInput,
  ReleaseReservationsResult,
  ReservationSummary,
} from '../domain/inventory-reservation.types';
import { InventoryReservationRepository } from '../repositories/inventory-reservation.repository';

@Injectable()
export class InventoryReservationService {
  constructor(
    private readonly reservations: InventoryReservationRepository,
    private readonly clock: InventoryClock,
  ) {}

  /** SRS §3.10.2 "View Active Reservation". */
  listActiveReservations(
    tenantId: string,
    filter: ActiveReservationListFilter,
    context: OrcaRlsContext,
  ): Promise<ActiveReservationPage> {
    return this.reservations.list(tenantId, filter, this.clock.now(), context);
  }

  /** "Summary Badge" của SRS §3.10.2: số reservation còn giữ hàng. */
  getReservationSummary(
    tenantId: string,
    context: OrcaRlsContext,
  ): Promise<ReservationSummary> {
    return this.reservations.summarize(tenantId, this.clock.now(), context);
  }

  /**
   * Nhả toàn bộ hàng mà một đơn con đang giữ (đường legacy SRS §3.10.2 "Release"). Theo ORCA đây là
   * thay đổi tồn kho vật lý: chưa có action được phê duyệt cho route (controller đang đóng) và
   * context seller bị RLS từ chối. `context` phải là principal kho `inventory.update` đã xác thực;
   * UC-50 (huỷ đơn có kiểm tra trạng thái/putback) không đồng nghĩa endpoint nhả tự do này.
   * Caller hệ thống sau này (job TTL, huỷ đơn) coi `NOT_ACTIVE` là no-op.
   */
  async releaseFulfillmentOrderReservations(
    input: ReleaseFulfillmentOrderReservationsInput,
    context: OrcaRlsContext,
  ): Promise<ReleaseReservationsResult> {
    const outcome = await this.reservations.releaseActiveForFulfillmentOrder(
      { ...input, reason: 'MANUAL', now: this.clock.now() },
      context,
    );

    switch (outcome.status) {
      case 'RELEASED':
        return {
          fulfillmentOrderId: input.fulfillmentOrderId,
          releasedReservations: outcome.releasedReservations,
        };
      case 'NOT_FOUND':
        throw reservationNotFound();
      case 'NOT_ACTIVE':
        throw reservationNotActive();
      default: {
        const unexpected: never = outcome;
        throw new Error(
          `Unhandled release outcome: ${JSON.stringify(unexpected)}`,
        );
      }
    }
  }
}
