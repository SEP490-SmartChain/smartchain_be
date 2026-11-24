import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';
import { InventoryFacade } from '../domain/inventory-facade.types';
import { readWaitingPutaway } from './putaway-waiting';
import {
  putawayCommand,
  putawayError,
  type PutawayAssignmentInput,
  type PutawayConfirmationInput,
} from '../domain/putaway-confirmation';
const TASK_SELECT = {
  id: true,
  tenantId: true,
  warehouseId: true,
  receivingRecordId: true,
  lotId: true,
  fromBinId: true,
  toBinId: true,
  qty: true,
  confirmedQty: true,
  status: true,
  assignedToPlatformUserId: true,
  version: true,
  orcaFromBin: { select: { code: true } },
  orcaToBin: { select: { code: true } },
  orcaLot: { select: { lotCode: true, productId: true } },
} satisfies Prisma.PutawayTaskSelect;
@Injectable()
export class PutawayConfirmationService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async waiting(context: OrcaRlsContext, cursor?: string) {
    this.scope(context, 'asn.read');
    if (
      cursor &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        cursor,
      )
    )
      throw putawayError('INVALID', 'Invalid waiting receipt cursor.');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, false);
      return readWaitingPutaway(tx, context.warehouseId, cursor);
    });
  }
  async list(context: OrcaRlsContext, cursor?: string) {
    this.scope(context, 'putaway.read');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, false);
      if (cursor && !/^[a-f0-9-]{36}$/i.test(cursor))
        throw putawayError('INVALID', 'Invalid task cursor.');
      const manager = await this.manager(tx);
      const tasks = await tx.putawayTask.findMany({
        where: {
          warehouseId: context.warehouseId,
          ...(cursor ? { id: { gt: cursor } } : {}),
          operationKey: { startsWith: 'putaway-plan:' },
          taskKind: 'INBOUND',
          ...(manager
            ? {}
            : {
                OR: [
                  { status: 'OPEN' },
                  { assignedToPlatformUserId: context.platformUserId },
                ],
              }),
        },
        select: TASK_SELECT,
        orderBy: { id: 'asc' },
        take: 101,
      });
      const items = [];
      for (const t of tasks.slice(0, 100)) {
        const sku = await tx.product.findFirst({
          where: { id: t.orcaLot.productId, tenantId: t.tenantId },
          select: { sku: true, name: true },
        });
        if (!sku)
          throw putawayError('CONFLICT', 'Task SKU metadata is unavailable.');
        items.push({
          id: t.id,
          version: t.version,
          status: t.status,
          qty: t.qty,
          confirmedQty: t.confirmedQty,
          assigneeId: t.assignedToPlatformUserId,
          fromBinCode: t.orcaFromBin?.code ?? '',
          toBinCode: t.orcaToBin.code,
          sku: sku.sku,
          productName: sku.name,
          lotCode: t.orcaLot.lotCode,
        });
      }
      return {
        items,
        moreTasks: tasks.length > 100,
        nextCursor: tasks.length > 100 ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }
  async assign(
    taskId: string,
    input: PutawayAssignmentInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'putaway.update');
    return this.change(taskId, input, context, 'ASSIGN');
  }
  async confirm(
    taskId: string,
    input: PutawayConfirmationInput,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'inventory.update');
    return this.change(taskId, input, context, 'CONFIRM');
  }
  private async change(
    taskId: string,
    input: PutawayAssignmentInput | PutawayConfirmationInput,
    context: OrcaRlsContext,
    kind: 'ASSIGN' | 'CONFIRM',
  ) {
    const { key, hash } = putawayCommand(
      taskId,
      context.actorScope === 'PLATFORM' ? context.platformUserId : '',
      input,
      kind,
    );
    try {
      let tenantId: string | undefined;
      const work = async (tx: Prisma.TransactionClient) => {
        await this.role(tx, kind === 'CONFIRM');
        const initial = await this.task(tx, taskId, context);
        // Planner/review lock receiving provenance before the task, then P3 locks bins and stock.
        await tx.$queryRaw`SELECT id FROM receiving_records WHERE id=${initial.receivingRecordId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM putaway_tasks WHERE id=${taskId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
        const t = await this.task(tx, taskId, context);
        tenantId = t.tenantId;
        const manager = await this.manager(tx);
        const prior = await tx.putawayAction.findUnique({
          where: {
            tenantId_operationKey: { tenantId: t.tenantId, operationKey: key },
          },
        });
        if (prior) {
          if (
            prior.requestHash !== hash ||
            prior.taskId !== t.id ||
            prior.actorId !== context.platformUserId ||
            prior.kind !== kind
          )
            throw putawayError(
              'CONFLICT',
              'Operation was already used with different confirmation or assignment details.',
            );
          if (
            kind === 'CONFIRM' &&
            t.assignedToPlatformUserId !== context.platformUserId
          )
            throw putawayError(
              'FORBIDDEN',
              'Current assigned Staff is required on replay.',
            );
          return {
            taskId: t.id,
            version: prior.expectedVersion + 1,
            status:
              kind === 'ASSIGN'
                ? ('ASSIGNED' as const)
                : ('COMPLETED' as const),
            confirmedQty: prior.qty ?? 0,
            assigneeId: prior.assigneeId,
          };
        }
        if (
          t.version !== input.expectedVersion ||
          !['OPEN', 'ASSIGNED'].includes(t.status)
        )
          throw putawayError(
            'CONFLICT',
            'Task changed or was already completed. Reload before a new operation.',
          );
        const [ready] = await tx.$queryRaw<
          { ready: boolean }[]
        >`SELECT public.orca_putaway_task_ready(${t.id}::uuid) AS ready`;
        if (!ready?.ready)
          throw putawayError(
            'CONFLICT',
            'Physical receipt, lot or warehouse is no longer eligible.',
          );
        const assignee =
          'assigneeId' in input
            ? input.assigneeId.toLowerCase()
            : context.platformUserId;
        const [eligible] = await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_putaway_staff(${assignee}::uuid,${context.warehouseId}::uuid) AS allowed`;
        if (!eligible?.allowed)
          throw putawayError(
            'FORBIDDEN',
            'Choose live Staff assigned to this warehouse.',
          );
        if (
          kind === 'ASSIGN' &&
          !manager &&
          (t.status !== 'OPEN' || assignee !== context.platformUserId)
        )
          throw putawayError(
            'FORBIDDEN',
            'Staff can only claim an open task for themselves.',
          );
        if (
          kind === 'CONFIRM' &&
          (t.status !== 'ASSIGNED' ||
            assignee !== t.assignedToPlatformUserId ||
            !('toBinScan' in input) ||
            (input.qty !== undefined && input.qty !== t.qty))
        )
          throw putawayError(
            'CONFLICT',
            'Assigned Staff must confirm the complete task quantity.',
          );
        await tx.putawayAction.create({
          data: {
            tenantId: t.tenantId,
            warehouseId: t.warehouseId,
            taskId: t.id,
            kind,
            actorId: context.platformUserId ?? '',
            assigneeId: assignee ?? '',
            expectedVersion: input.expectedVersion,
            operationKey: key,
            requestHash: hash,
            ...('toBinScan' in input
              ? {
                  fromBinScan: input.fromBinScan,
                  toBinScan: input.toBinScan,
                  skuScan: input.skuScan,
                  lotScan: input.lotScan,
                  qty: t.qty,
                }
              : {}),
          },
        });
        await tx.putawayTask.update({
          where: { id: t.id },
          data: {
            status: kind === 'ASSIGN' ? 'ASSIGNED' : 'COMPLETED',
            confirmedQty: kind === 'CONFIRM' ? t.qty : 0,
            assignedToPlatformUserId: assignee,
            version: { increment: 1 },
          },
        });
        if (kind === 'CONFIRM') {
          const source = await tx.inventoryTransaction.findFirst({
            where: {
              tenantId: t.tenantId,
              warehouseId: t.warehouseId,
              type: 'RECEIVE',
              refType: 'receiving_record',
              refId: t.receivingRecordId,
              binId: t.fromBinId,
              onHandDelta: { gt: 0 },
            },
            select: { stockId: true },
          });
          if (!source?.stockId)
            throw putawayError(
              'CONFLICT',
              'Actual receiving stock is required.',
            );
          await this.inventory.move(
            {
              tenantId: t.tenantId,
              warehouseId: t.warehouseId,
              stockId: source.stockId,
              toBinId: t.toBinId,
              qty: t.qty,
              putawayTaskId: t.id,
              operationKey: key,
            },
            context,
            tx,
          );
        }
        return {
          taskId: t.id,
          version: t.version + 1,
          status:
            kind === 'ASSIGN' ? ('ASSIGNED' as const) : ('COMPLETED' as const),
          confirmedQty: kind === 'CONFIRM' ? t.qty : 0,
          assigneeId: assignee,
        };
      };
      const result =
        kind === 'CONFIRM'
          ? await this.inventory.transaction(context, work)
          : await this.db.withOrcaContext(context, work);
      if (kind === 'CONFIRM') {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `putaway-completed:${result.taskId}`,
            topic: 'putaway.completed',
            tenantId,
            warehouseId: context.warehouseId,
            payload: {
              taskId: result.taskId,
              confirmedQty: result.confirmedQty,
              warehouseId: context.warehouseId,
            },
          })
          .catch(() => undefined);
      }
      return result;
    } catch (e) {
      if (e instanceof ApplicationError && e.code.startsWith('INVENTORY.'))
        throw putawayError(
          e.category === 'AUTHORIZATION' ? 'FORBIDDEN' : 'CONFLICT',
          e.message,
        );
      if (
        (e instanceof Prisma.PrismaClientKnownRequestError &&
          ['P2002', 'P2004', 'P2010', 'P2028', 'P2034'].includes(e.code)) ||
        (e instanceof Prisma.PrismaClientUnknownRequestError &&
          /PostgresError \{ code: "(?:23514|42501|55P03|40P01|40001)"/.test(
            e.message,
          ))
      )
        throw putawayError(
          'CONFLICT',
          'Task, scans, source or destination capacity changed. Reload and preserve an uncertain operation.',
        );
      throw e;
    }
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
        receivingRecordId: { not: null },
      },
      select: TASK_SELECT,
    });
    if (!task || !task.receivingRecordId || !task.fromBinId)
      throw putawayError(
        'NOT_FOUND',
        'Putaway task is outside this assigned warehouse.',
      );
    return {
      ...task,
      receivingRecordId: task.receivingRecordId,
      fromBinId: task.fromBinId,
    };
  }
  private async manager(tx: Prisma.TransactionClient) {
    const [r] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AS allowed`;
    return r?.allowed === true;
  }
  private async role(tx: Prisma.TransactionClient, confirm: boolean) {
    const [r] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_has_platform_role(${confirm ? ['WAREHOUSE_STAFF'] : ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF']}::text[]) AS allowed`;
    if (!r?.allowed)
      throw putawayError(
        'FORBIDDEN',
        'Current assigned warehouse role is required.',
      );
  }
  private scope(
    context: OrcaRlsContext,
    action: 'putaway.read' | 'putaway.update' | 'inventory.update' | 'asn.read',
  ): asserts context is OrcaRlsContext & { warehouseId: string } {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw putawayError(
        'FORBIDDEN',
        'Authenticated assigned warehouse putaway access is required.',
      );
  }
}
