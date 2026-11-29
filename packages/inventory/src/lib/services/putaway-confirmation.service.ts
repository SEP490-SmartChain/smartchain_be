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
  orcaToBin: { select: { code: true, barcode: true } },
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
  async waitingForAsn(context: OrcaRlsContext, asnId: string) {
    this.scope(context, 'asn.read');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, false);
      const items = [];
      let cursor: string | null = null;
      do {
        const page = await readWaitingPutaway(
          tx,
          context.warehouseId,
          cursor ?? undefined,
          asnId,
        );
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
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
  async placementOptions(
    taskId: string,
    context: OrcaRlsContext,
  ): Promise<{
    taskId: string;
    version: number;
    suggestedBinBarcode: string | null;
    items: { code: string; barcode: string | null; maxQty: number }[];
  }> {
    this.scope(context, 'inventory.update');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, true);
      const task = await this.task(tx, taskId, context);
      if (
        task.status !== 'ASSIGNED' ||
        task.assignedToPlatformUserId !== context.platformUserId
      )
        throw putawayError(
          'FORBIDDEN',
          'Only the assigned Staff can choose a placement.',
        );
      const items = await tx.$queryRaw<
        { code: string; barcode: string | null; maxQty: number }[]
      >`
        SELECT b.code, b.barcode, capacity.units AS "maxQty"
        FROM bin_locations b
        JOIN warehouse_zones z ON z.id=b.zone_id AND z.warehouse_id=b.warehouse_id
        CROSS JOIN LATERAL (
          SELECT public.orca_putaway_bin_units(${task.id}::uuid,b.id) units
        ) capacity
        WHERE b.warehouse_id=${task.warehouseId}::uuid AND b.is_active
          AND z.is_active AND z.zone_type='STORAGE' AND capacity.units>0
        ORDER BY (b.id=${task.toBinId}::uuid) DESC, b.code
        LIMIT 100`;
      return {
        taskId: task.id,
        version: task.version,
        suggestedBinBarcode: task.orcaToBin.barcode,
        items,
      };
    });
  }

  async labelDetails(taskId: string, context: OrcaRlsContext) {
    this.scope(context, 'putaway.read');
    return this.db.withOrcaContext(context, async (tx) => {
      if (!(await this.manager(tx)))
        throw putawayError(
          'FORBIDDEN',
          'Assigned Warehouse Manager access is required.',
        );
      const task = await this.task(tx, taskId, context);
      return {
        binBarcode: task.orcaToBin.barcode,
        skuQr: `ORCA:SKU:${task.orcaLot.productId}`,
        lotQr: `ORCA:LOT:${task.lotId}`,
        verified: await this.labelsVerified(tx, task.id, task.toBinId),
      };
    });
  }

  async verifyLabels(
    taskId: string,
    expectedVersion: number,
    binBarcode: string,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'putaway.update');
    return this.db.withOrcaContext(context, async (tx) => {
      if (!(await this.manager(tx)))
        throw putawayError(
          'FORBIDDEN',
          'Assigned Warehouse Manager access is required.',
        );
      await tx.$queryRaw`SELECT id FROM putaway_tasks WHERE id=${taskId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
      const task = await this.task(tx, taskId, context);
      if (
        task.version !== expectedVersion ||
        !['OPEN', 'ASSIGNED'].includes(task.status)
      )
        throw putawayError(
          'CONFLICT',
          'Reload the active putaway task before verifying labels.',
        );
      const bins = await tx.binLocation.findMany({
        where: {
          warehouseId: task.warehouseId,
          barcode: binBarcode,
          isActive: true,
          orcaZone: { isActive: true, zoneType: 'STORAGE' },
        },
        select: { id: true, code: true },
        take: 2,
      });
      const [bin] = bins;
      if (!bin || bins.length !== 1)
        throw putawayError(
          'CONFLICT',
          'Scan the printed QR of an active storage bin in this warehouse.',
        );
      const actorId =
        context.actorScope === 'PLATFORM' ? context.platformUserId : '';
      await tx.$executeRaw`
        INSERT INTO putaway_label_verifications (task_id, warehouse_id, bin_id, actor_id, lot_code, bin_barcode)
        VALUES (${task.id}::uuid,${task.warehouseId}::uuid,${bin.id}::uuid,${actorId}::uuid,${task.orcaLot.lotCode},${binBarcode})
        ON CONFLICT (task_id,bin_id,lot_code,bin_barcode) DO NOTHING
      `;
      return { binCode: bin.code, verified: true };
    });
  }

  async assertLabelsVerified(
    taskIds: readonly string[],
    binId: string,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'inventory.update');
    return this.db.withOrcaContext(context, async (tx) => {
      for (const taskId of taskIds) {
        await this.task(tx, taskId, context);
        if (!(await this.labelsVerified(tx, taskId, binId)))
          this.labelsRequired();
      }
    });
  }

  private async labelsVerified(
    tx: Prisma.TransactionClient,
    taskId: string,
    binId: string,
  ) {
    const [row] = await tx.$queryRaw<{ verified: boolean }[]>`
      SELECT public.orca_putaway_labels_verified(${taskId}::uuid,${binId}::uuid) AS verified
    `;
    return row?.verified === true;
  }

  private labelsRequired(): never {
    throw new ApplicationError({
      category: 'CONFLICT',
      code: 'INBOUND.PUTAWAY_LABELS_REQUIRED',
      message:
        'Manager phải xác minh đã dán tem hàng/lô và QR của ô kệ này trước khi xác nhận cất.',
    });
  }

  async placementHistory(
    taskId: string,
    context: OrcaRlsContext,
  ): Promise<
    {
      id: string;
      binCode: string;
      qty: number;
      actorId: string;
      reason: string | null;
      createdAt: string;
    }[]
  > {
    this.scope(context, 'putaway.read');
    return this.db.withOrcaContext(context, async (tx) => {
      if (!(await this.manager(tx)))
        throw putawayError(
          'FORBIDDEN',
          'Assigned Warehouse Manager access is required.',
        );
      const task = await this.task(tx, taskId, context);
      const actions = await tx.putawayAction.findMany({
        where: {
          taskId: task.id,
          tenantId: task.tenantId,
          warehouseId: task.warehouseId,
          kind: 'CONFIRM',
        },
        select: {
          id: true,
          qty: true,
          actorId: true,
          reason: true,
          createdAt: true,
          destinationBin: { select: { code: true } },
        },
        orderBy: { expectedVersion: 'desc' },
        take: 100,
      });
      return actions.flatMap((action) =>
        action.qty === null
          ? []
          : [
              {
                id: action.id,
                binCode: action.destinationBin?.code ?? task.orcaToBin.code,
                qty: action.qty,
                actorId: action.actorId,
                reason: action.reason,
                createdAt: action.createdAt.toISOString(),
              },
            ],
      );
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
          const confirmedQty = prior.resultConfirmedQty ?? prior.qty ?? 0;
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
              kind === 'CONFIRM' && confirmedQty === t.qty
                ? ('COMPLETED' as const)
                : ('ASSIGNED' as const),
            confirmedQty,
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
        const confirmation = 'toBinScan' in input ? input : undefined;
        const qty = confirmation
          ? (confirmation.qty ?? t.qty - t.confirmedQty)
          : 0;
        const confirmedQty = t.confirmedQty + qty;
        if (
          confirmation &&
          (t.status !== 'ASSIGNED' ||
            assignee !== t.assignedToPlatformUserId ||
            qty <= 0 ||
            confirmedQty > t.qty)
        )
          throw putawayError(
            'CONFLICT',
            'Assigned Staff can only confirm a quantity within the remaining task balance.',
          );
        const destination = confirmation
          ? await this.destination(tx, t, confirmation)
          : undefined;
        if (
          destination &&
          !(await this.labelsVerified(tx, taskId, destination.id))
        )
          this.labelsRequired();
        const status = confirmedQty === t.qty ? 'COMPLETED' : 'ASSIGNED';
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
            resultConfirmedQty: confirmedQty,
            ...(confirmation && destination
              ? {
                  fromBinScan: confirmation.fromBinScan,
                  toBinScan: confirmation.toBinScan,
                  skuScan:
                    confirmation.skuScan === `ORCA:SKU:${t.orcaLot.productId}`
                      ? (
                          await tx.product.findFirstOrThrow({
                            where: {
                              id: t.orcaLot.productId,
                              tenantId: t.tenantId,
                            },
                            select: { sku: true },
                          })
                        ).sku
                      : confirmation.skuScan,
                  lotScan:
                    confirmation.lotScan === `ORCA:LOT:${t.lotId}`
                      ? t.orcaLot.lotCode
                      : confirmation.lotScan,
                  qty,
                  destinationBinId: destination.id,
                  reason: confirmation.reason,
                }
              : {}),
          },
        });
        await tx.putawayTask.update({
          where: { id: t.id },
          data: {
            status,
            confirmedQty,
            assignedToPlatformUserId: assignee,
            version: { increment: 1 },
          },
        });
        if (destination) {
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
              toBinId: destination.id,
              qty,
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
          status,
          confirmedQty,
          assigneeId: assignee,
        };
      };
      const result =
        kind === 'CONFIRM'
          ? await this.inventory.transaction(context, work)
          : await this.db.withOrcaContext(context, work);
      if (kind === 'CONFIRM' && result.status === 'COMPLETED') {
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
  private async destination(
    tx: Prisma.TransactionClient,
    task: { warehouseId: string; toBinId: string },
    input: PutawayConfirmationInput,
  ): Promise<{ id: string }> {
    const bins = await tx.binLocation.findMany({
      where: {
        warehouseId: task.warehouseId,
        isActive: true,
        orcaZone: { isActive: true, zoneType: 'STORAGE' },
        OR: [{ code: input.toBinScan }, { barcode: input.toBinScan }],
      },
      select: { id: true },
      take: 2,
    });
    const [bin] = bins;
    if (!bin || bins.length !== 1)
      throw putawayError(
        'CONFLICT',
        'Scan an unambiguous active storage bin in this warehouse.',
      );
    if (bin.id !== task.toBinId && !input.reason)
      throw putawayError(
        'CONFLICT',
        'Record why a different storage bin was used.',
      );
    return bin;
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
