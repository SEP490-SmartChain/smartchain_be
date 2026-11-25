import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type PutawayBinOverride } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import {
  putawayBinOverrideCommand,
  type PutawayBinOverrideInput,
} from '../domain/putaway-bin-override';
import { putawayError } from '../domain/putaway-confirmation';

type PutawayOverrideRole = 'WAREHOUSE_MANAGER' | 'WAREHOUSE_STAFF';

export interface PutawayBinOverrideResult {
  readonly id: string;
  readonly taskId: string;
  readonly version: number;
  readonly fromBinId: string;
  readonly toBinId: string;
  readonly fromBinCode: string;
  readonly toBinCode: string;
  readonly reason: string;
  readonly actorId: string;
  readonly createdAt: string;
}

@Injectable()
export class PutawayBinOverrideService {
  constructor(
    private readonly db: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async options(
    taskId: string,
    context: OrcaRlsContext,
    search = '',
  ): Promise<{
    taskId: string;
    version: number;
    items: { id: string; code: string }[];
    moreBins: boolean;
  }> {
    this.scope(context, 'putaway.update');
    if (typeof search !== 'string' || search.length > 64)
      throw putawayError('INVALID', 'Use a bounded bin search.');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.requireLiveRole(tx, 'WAREHOUSE_MANAGER');
      const task = await this.task(tx, taskId, context);
      const [ready] = await tx.$queryRaw<
        { ready: boolean }[]
      >`SELECT public.orca_putaway_task_ready(${task.id}::uuid) AS ready`;
      if (
        !ready?.ready ||
        !['OPEN', 'ASSIGNED'].includes(task.status) ||
        task.confirmedQty >= task.qty
      )
        throw putawayError(
          'CONFLICT',
          'Only current eligible tasks with units remaining can change destination.',
        );
      const pattern = `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`;
      // The existing authorized operational read model sees occupancy/holds in this warehouse,
      // but returns only compatible bin identities, never another seller's stock or ownership.
      const bins = await tx.$queryRaw<{ id: string; code: string }[]>`
        SELECT b.id,b.code FROM bin_locations b JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
        JOIN inventory_stocks source ON source.tenant_id=${task.tenantId}::uuid AND source.lot_id=${task.lotId}::uuid AND source.bin_id=${task.fromBinId}::uuid AND source.stock_state='RECEIVING'
        LEFT JOIN bin_occupancies o ON o.bin_id=b.id
        LEFT JOIN LATERAL (SELECT coalesce(sum(i.on_hand_qty::numeric*i.unit_weight_g),0) weight,coalesce(sum(i.on_hand_qty::numeric*i.unit_volume_m3),0) volume FROM inventory_stocks i WHERE i.bin_id=b.id) used ON true
        LEFT JOIN LATERAL (SELECT coalesce(sum((t.qty-t.confirmed_qty)::numeric*i.unit_weight_g),0) weight,coalesce(sum((t.qty-t.confirmed_qty)::numeric*i.unit_volume_m3),0) volume
         FROM putaway_tasks t JOIN inventory_stocks i ON i.tenant_id=t.tenant_id AND i.lot_id=t.lot_id AND i.bin_id=t.from_bin_id AND i.stock_state='RECEIVING'
         WHERE t.to_bin_id=b.id AND t.task_kind='INBOUND' AND t.status IN ('OPEN','ASSIGNED') AND t.id<>${task.id}::uuid) held ON true
        WHERE b.warehouse_id=${task.warehouseId}::uuid AND b.id<>${task.toBinId}::uuid AND b.is_active AND z.is_active AND z.zone_type='STORAGE'
        AND (o.tenant_id IS NULL OR o.tenant_id=${task.tenantId}::uuid) AND (b.code ILIKE ${pattern} OR b.barcode=${search.trim()})
        AND used.weight+held.weight+${task.qty - task.confirmedQty}::numeric*source.unit_weight_g<=b.max_weight_g
        AND used.volume+held.volume+${task.qty - task.confirmedQty}::numeric*source.unit_volume_m3<=b.max_volume_m3
        ORDER BY b.code,b.id LIMIT 101`;
      return {
        taskId: task.id,
        version: task.version,
        items: bins.slice(0, 100),
        moreBins: bins.length > 100,
      };
    });
  }

  async history(
    taskId: string,
    context: OrcaRlsContext,
  ): Promise<PutawayBinOverrideResult[]> {
    this.scope(context, 'putaway.read');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.requireLiveRole(tx, 'WAREHOUSE_MANAGER');
      const task = await this.task(tx, taskId, context);
      const rows = await tx.putawayBinOverride.findMany({
        where: { taskId: task.id, warehouseId: task.warehouseId },
        orderBy: { expectedVersion: 'desc' },
        take: 100,
      });
      return rows.map((row) => this.result(row));
    });
  }

  async overrideBin(
    taskId: string,
    input: PutawayBinOverrideInput,
    context: OrcaRlsContext,
  ): Promise<PutawayBinOverrideResult> {
    return this.updateDestination(taskId, input, context, 'WAREHOUSE_MANAGER');
  }

  async overrideMobileDestination(
    taskId: string,
    input: PutawayBinOverrideInput,
    context: OrcaRlsContext,
  ): Promise<PutawayBinOverrideResult> {
    return this.updateDestination(taskId, input, context, 'WAREHOUSE_STAFF');
  }

  private async updateDestination(
    taskId: string,
    input: PutawayBinOverrideInput,
    context: OrcaRlsContext,
    role: PutawayOverrideRole,
  ): Promise<PutawayBinOverrideResult> {
    this.scope(context, 'putaway.update');
    const command = putawayBinOverrideCommand(
      taskId,
      context.actorScope === 'PLATFORM' ? context.platformUserId : '',
      input,
    );
    try {
      return await this.db
        .withOrcaContext(context, async (tx) => {
          await this.requireLiveRole(tx, role);
          const initial = await this.task(tx, taskId, context);
          await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
          await tx.$queryRaw`SELECT id FROM receiving_records WHERE id=${initial.receivingRecordId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM putaway_tasks WHERE id=${initial.id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          await this.requireLiveRole(tx, role);
          const task = await this.task(tx, taskId, context);
          if (
            role === 'WAREHOUSE_STAFF' &&
            task.assignedToPlatformUserId !== null &&
            task.assignedToPlatformUserId !== context.platformUserId
          ) {
            throw putawayError(
              'FORBIDDEN',
              'This task is assigned to another warehouse user.',
            );
          }
          const prior = await tx.putawayBinOverride.findUnique({
            where: {
              tenantId_operationKey: {
                tenantId: task.tenantId,
                operationKey: command.key,
              },
            },
          });
          if (prior) {
            if (
              prior.requestHash !== command.hash ||
              prior.taskId !== task.id ||
              prior.actorId !== context.platformUserId
            )
              throw putawayError(
                'CONFLICT',
                'This operation was used for a different bin decision.',
              );
            return this.result(prior);
          }
          if (
            task.version !== input.expectedVersion ||
            !['OPEN', 'ASSIGNED'].includes(task.status) ||
            task.confirmedQty >= task.qty ||
            task.toBinId === input.toBinId.toLowerCase()
          )
            throw putawayError(
              'CONFLICT',
              'Reload the task with units remaining and choose a different destination.',
            );
          await tx.$queryRaw`SELECT id FROM bin_locations WHERE warehouse_id=${task.warehouseId}::uuid AND id IN(${task.fromBinId}::uuid,${task.toBinId}::uuid,${input.toBinId}::uuid) ORDER BY id FOR UPDATE`;
          const target = await tx.binLocation.findFirst({
            where: {
              id: input.toBinId.toLowerCase(),
              warehouseId: task.warehouseId,
              isActive: true,
              orcaZone: { isActive: true, zoneType: 'STORAGE' },
            },
            select: { id: true, code: true },
          });
          if (!target)
            throw putawayError(
              'CONFLICT',
              'Choose active storage in this assigned warehouse.',
            );
          const proof = await tx.putawayBinOverride.create({
            data: {
              tenantId: task.tenantId,
              warehouseId: task.warehouseId,
              taskId: task.id,
              actorId: context.platformUserId ?? '',
              fromBinId: task.toBinId,
              toBinId: target.id,
              fromBinCode: task.orcaToBin.code,
              toBinCode: target.code,
              reason: input.reason,
              expectedVersion: task.version,
              operationKey: command.key,
              requestHash: command.hash,
            },
          });
          // SQL rechecks the existing source/lot/QC/capacity invariants under ordered bin locks.
          await tx.putawayTask.update({
            where: { id: task.id },
            data: { toBinId: target.id, version: { increment: 1 } },
          });
          await tx.binOccupancy.createMany({
            data: [
              {
                binId: target.id,
                tenantId: task.tenantId,
                warehouseId: task.warehouseId,
                claimedAt: proof.createdAt,
              },
            ],
            skipDuplicates: true,
          });
          await tx.$executeRaw`DELETE FROM bin_occupancies o WHERE o.bin_id=${task.toBinId}::uuid AND o.tenant_id=${task.tenantId}::uuid AND o.warehouse_id=${task.warehouseId}::uuid
          AND NOT EXISTS(SELECT 1 FROM inventory_stocks i WHERE i.bin_id=o.bin_id AND (i.on_hand_qty>0 OR i.reserved_qty>0))
          AND NOT EXISTS(SELECT 1 FROM putaway_tasks t WHERE t.to_bin_id=o.bin_id AND t.status IN ('OPEN','ASSIGNED') AND t.confirmed_qty<t.qty)`;
          return this.result(proof);
        })
        .then((res) => {
          void this.realtime
            ?.emitDomainSignal({
              dedupKey: `putaway-bin-override:${res.id}`,
              topic: 'putaway.bin_overridden',
              warehouseId: context.warehouseId,
              payload: {
                taskId: res.taskId,
                fromBinCode: res.fromBinCode,
                toBinCode: res.toBinCode,
                reason: res.reason,
              },
            })
            .catch(() => undefined);
          return res;
        });
    } catch (error) {
      if (
        (error instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(error.code)) ||
        (error instanceof Prisma.PrismaClientUnknownRequestError &&
          /PostgresError \{ code: "(?:23514|42501|55P03|40P01|40001)"/.test(
            error.message,
          ))
      ) {
        throw putawayError(
          'CONFLICT',
          'Task, source, ownership or reserved bin capacity changed. Reload; preserve an uncertain operation.',
        );
      }
      throw error;
    }
  }

  private result(proof: PutawayBinOverride): PutawayBinOverrideResult {
    return {
      id: proof.id,
      taskId: proof.taskId,
      version: proof.expectedVersion + 1,
      fromBinId: proof.fromBinId,
      toBinId: proof.toBinId,
      fromBinCode: proof.fromBinCode,
      toBinCode: proof.toBinCode,
      reason: proof.reason,
      actorId: proof.actorId,
      createdAt: proof.createdAt.toISOString(),
    };
  }

  private async task(
    tx: Prisma.TransactionClient,
    id: string,
    context: OrcaRlsContext,
  ) {
    const task = await tx.putawayTask.findFirst({
      where: {
        id,
        warehouseId: context.warehouseId,
        operationKey: { startsWith: 'putaway-plan:' },
        taskKind: 'INBOUND',
      },
      include: { orcaToBin: { select: { code: true } } },
    });
    if (!task?.receivingRecordId || !task.fromBinId)
      throw putawayError(
        'NOT_FOUND',
        'Task is outside this assigned warehouse.',
      );
    return {
      ...task,
      receivingRecordId: task.receivingRecordId,
      fromBinId: task.fromBinId,
    };
  }

  private async requireLiveRole(
    tx: Prisma.TransactionClient,
    role: PutawayOverrideRole,
  ): Promise<void> {
    const [grant] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_has_platform_role(ARRAY[${role}::text]) AS allowed`;
    if (!grant?.allowed)
      throw putawayError(
        'FORBIDDEN',
        'An assigned warehouse user with the required role is needed to change a suggested bin.',
      );
  }

  private scope(
    context: OrcaRlsContext,
    action: 'putaway.read' | 'putaway.update',
  ): void {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw putawayError(
        'FORBIDDEN',
        'Assigned warehouse context is required.',
      );
  }
}
