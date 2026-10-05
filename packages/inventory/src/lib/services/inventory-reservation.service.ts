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
   * SRS §3.10.2 "Release": Dispatcher/Tenant Admin nhả toàn bộ hàng mà đơn con đang giữ.
   * Caller hệ thống sau này (job TTL, huỷ đơn) gọi repository và coi `NOT_ACTIVE` là no-op.
   */
  async releaseFulfillmentOrderReservations(
    input: ReleaseFulfillmentOrderReservationsInput,
  ): Promise<ReleaseReservationsResult> {
    const outcome = await this.reservations.releaseActiveForFulfillmentOrder({
      ...input,
      reason: 'MANUAL',
      now: this.clock.now(),
    });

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
