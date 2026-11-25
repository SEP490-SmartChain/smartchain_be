import { RealtimeEventBusPort, type CursorPaginatedData } from '@orca/shared';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { AuthClock } from '../adapters/auth-clock';
import { forbidden } from '../domain/auth.errors';
import type { AuthPrincipal } from '../domain/auth.types';
import { decide, decideRoles } from '../domain/authz';
import type {
  AssignStaffWarehousesDto,
  PlatformStaffQueryDto,
  PlatformStaffResponseDto,
  StaffWarehouseOptionDto,
} from '../dto/platform-staff.dto';
import { PlatformStaffRepository } from '../repositories/platform-staff.repository';

@Injectable()
export class PlatformStaffService {
  constructor(
    private readonly repository: PlatformStaffRepository,
    private readonly clock: AuthClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  putawayOptions(actor: AuthPrincipal, warehouseId: string) {
    if (!decideRoles(actor, ['WAREHOUSE_MANAGER']).allowed) throw forbidden();
    return this.repository.putawayOptions(actor, warehouseId);
  }

  list(
    actor: AuthPrincipal,
    query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<PlatformStaffResponseDto>> {
    this.requireAdmin(actor);
    return this.repository.list(actor, query);
  }

  hasActiveAdminEmail(actor: AuthPrincipal, email: string): Promise<boolean> {
    this.requireAdmin(actor);
    return this.repository.hasActiveAdminEmail(actor, email);
  }
  warehouseOptions(
    actor: AuthPrincipal,
    query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<StaffWarehouseOptionDto>> {
    this.requireAdmin(actor);
    return this.repository.warehouseOptions(actor, query);
  }
  replace(
    actor: AuthPrincipal,
    targetId: string,
    input: AssignStaffWarehousesDto,
  ): Promise<PlatformStaffResponseDto> {
    this.requireAdmin(actor);
    if (!decide(actor, 'warehouse.assign').allowed) throw forbidden();
    const pending = this.repository.replace(
      actor,
      targetId,
      input.warehouseIds,
      this.clock.now(),
    );
    void Promise.resolve(pending)
      .then((updated) => {
        if (!updated) return;
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `warehouses-assigned:${targetId}:${updated.warehouseIds.join(',')}`,
            topic: 'platform_user.warehouses_assigned',
            recipientUserId: targetId,
            payload: {
              recipientUserId: targetId,
              warehouseIds: updated.warehouseIds,
              warehouseCount: updated.warehouseIds.length,
            },
          })
          .catch(() => undefined);
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
      })
      .catch(() => undefined);
    return pending;
  }
  private requireAdmin(actor: AuthPrincipal): void {
    if (!decideRoles(actor, ['ORCA_ADMIN']).allowed) throw forbidden();
  }
}
