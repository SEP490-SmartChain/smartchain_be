import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type StockDispositionRequest } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, RealtimeEventBusPort } from '@orca/shared';
import { InventoryFacade } from '../domain/inventory-facade.types';
import { inventoryError } from '../domain/inventory-operation.errors';
import {
  assertWorkflowVersion,
  canonicalWorkflow,
  workflowEvidenceObject,
  workflowJournal,
  workflowOperationId,
  workflowQuantity,
  workflowReason,
  workflowRole,
  workflowStorage,
} from '../domain/workflow-command';
import {
  CountAssignmentDto,
  CountObservationDto,
  CountPlanDto,
  DispositionConfirmDto,
  DispositionRequestDto,
  PutbackConfirmDto,
  PutbackRequestDto,
  PutbackRetargetDto,
  WorkflowCommandDto,
  WorkflowEvidenceDto,
  WorkflowReviewDto,
} from '../dto/inventory-workflow.dto';
import {
  InventoryRestorationService,
  type PutbackSource,
} from './inventory-restoration.service';
const COUNT_LINE_LIMIT = 200;
/** BR-31 presentation only: never divides by zero and never decides approval. */
function countVariancePercent(
  varianceQty: number | null,
  expectedQty: number,
): number | null {
  if (varianceQty === null || expectedQty === 0) return null;
  return Number(((varianceQty / expectedQty) * 100).toFixed(2));
}
const COUNT_INCLUDE = {
  orcaCycleCountLineCycleCountId: {
    include: {
      orcaStock: {
        select: {
          orcaLot: { select: { lotCode: true } },
          orcaBin: { select: { code: true } },
          product: { select: { sku: true } },
        },
      },
    },
  },
} satisfies Prisma.CycleCountInclude;
@Injectable()
export class InventoryWorkflowService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
    private readonly restoration: InventoryRestorationService,
    @Optional() private readonly storage?: EvidenceStorage,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  private run<T>(
    context: OrcaRlsContext,
    roles: readonly string[],
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(tx, context, roles);
      return work(tx);
    });
  }
  private async manager(tx: Prisma.TransactionClient) {
    const [r] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AS allowed`;
    return r?.allowed === true;
  }
  private actor(context: OrcaRlsContext) {
    if (context.actorScope !== 'PLATFORM')
      throw inventoryError('FORBIDDEN', 'Warehouse actor required.');
    return context.platformUserId;
  }
  private async count(
    tx: Prisma.TransactionClient,
    id: string,
    context: OrcaRlsContext,
  ) {
    await tx.$queryRaw`SELECT id FROM cycle_counts WHERE id=${id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    const row = await tx.cycleCount.findFirst({
      where: { id, warehouseId: context.warehouseId },
      include: COUNT_INCLUDE,
    });
    if (
      !row ||
      (!(await this.manager(tx)) &&
        row.assignedToPlatformUserId !== this.actor(context))
    )
      throw inventoryError('NOT_FOUND', 'Assigned count unavailable.');
    return row;
  }
  async counts(context: OrcaRlsContext, cursor?: string) {
    return this.run(
      context,
      ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
      async (tx) => {
        const manager = await this.manager(tx);
        const rows = await tx.cycleCount.findMany({
          where: {
            warehouseId: context.warehouseId,
            ...(!manager
              ? { assignedToPlatformUserId: this.actor(context) }
              : {}),
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          include: COUNT_INCLUDE,
          orderBy: { id: 'asc' },
          take: 51,
        });
        return {
          items: rows.slice(0, 50).map((c) => ({
            id: c.id,
            version: c.version,
            status: c.status,
            round: c.round,
            reviewReason: c.reviewReason,
            createReason: c.createReason,
            countWindowStart: c.countWindowStart?.toISOString() ?? null,
            countWindowEnd: c.countWindowEnd?.toISOString() ?? null,
            snapshotAt: c.snapshotAt.toISOString(),
            assignedToPlatformUserId: c.assignedToPlatformUserId,
            lines: c.orcaCycleCountLineCycleCountId.map((l) => ({
              id: l.id,
              sku: l.orcaStock.product.sku,
              lotCode: l.orcaStock.orcaLot?.lotCode,
              binCode: l.orcaStock.orcaBin?.code,
              observedQty: l.observedQty,
              reviewStatus: l.reviewStatus,
              hasEvidence: !!l.evidenceKey,
              // Blind counting: the snapshot, variance and money never leave the Manager projection.
              ...(manager
                ? {
                    expectedQty: l.expectedQty,
                    varianceQty: l.varianceQty,
                    variancePercent: countVariancePercent(
                      l.varianceQty,
                      l.expectedQty,
                    ),
                  }
                : {}),
            })),
          })),
          nextCursor: rows.length > 50 ? rows[49]?.id : null,
        };
      },
    );
  }
  /** Bounded server-side options for the plan form; never a broad list of foreign warehouses. */
  async countOptions(context: OrcaRlsContext) {
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const bins = await tx.binLocation.findMany({
        where: { warehouseId: context.warehouseId, isActive: true },
        select: { id: true, code: true, barcode: true },
        orderBy: { code: 'asc' },
        take: 200,
      });
      // Bounded directory projection (CR-03): identity tables stay closed to count actions.
      const staff = await tx.$queryRaw<{ id: string; fullName: string }[]>`
        SELECT id, "fullName" FROM public.orca_count_warehouse_staff(${context.warehouseId}::uuid)`;
      // RR-08: options and plan selection share the eligibility rule (mapped LOT_BIN positions).
      const stocks = await tx.inventoryStock.findMany({
        where: {
          warehouseId: context.warehouseId,
          positionKind: 'LOT_BIN',
          binId: { not: null },
          lotId: { not: null },
        },
        select: { product: { select: { sku: true } } },
        orderBy: { id: 'asc' },
        take: 500,
      });
      return {
        bins,
        staff: staff ?? [],
        skuCodes: [...new Set(stocks.map((s) => s.product.sku))].sort(),
      };
    });
  }
  /** UC-57: the Manager opens the plan, the server resolves the snapshot inside one transaction. */
  async createCount(input: CountPlanDto, context: OrcaRlsContext) {
    workflowReason(input.reason);
    const binIds = this.boundedList(input.binIds, 50, 'bin');
    const skuCodes = this.boundedList(input.skuCodes, 100, 'sku');
    if (!binIds.length && !skuCodes.length)
      throw inventoryError(
        'INVALID_SOURCE',
        'At least one bin or SKU filter is required.',
      );
    const window = this.countWindow(
      input.countWindowStart,
      input.countWindowEnd,
    );
    const planId = randomUUID();
    const res = await this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      await this.assertCountAssignee(tx, input.assigneeId, context);
      return this.countJournal(
        tx,
        context,
        'CREATE',
        planId,
        input,
        async () => {
          // One statement locks the candidate positions and reads the expected quantity they hold.
          const rows = await tx.$queryRaw<
            { id: string; tenant_id: string; on_hand_qty: number }[]
          >`SELECT id, tenant_id, on_hand_qty FROM inventory_stocks
             WHERE warehouse_id=${context.warehouseId}::uuid
              AND position_kind='LOT_BIN' AND bin_id IS NOT NULL AND lot_id IS NOT NULL
              AND (${binIds.length ? Prisma.sql`bin_id = ANY(${binIds}::uuid[])` : Prisma.sql`true`})
              AND (${skuCodes.length ? Prisma.sql`product_id IN (SELECT id FROM products WHERE tenant_id=inventory_stocks.tenant_id AND sku = ANY(${skuCodes}::text[]))` : Prisma.sql`true`})
             ORDER BY id ASC LIMIT ${COUNT_LINE_LIMIT + 1} FOR SHARE`;
          if (!rows.length)
            throw inventoryError(
              'INVALID_SOURCE',
              'Selected filters resolve no stock position.',
            );
          if (rows.length > COUNT_LINE_LIMIT)
            throw inventoryError(
              'LIMIT_EXCEEDED',
              `A plan is limited to ${COUNT_LINE_LIMIT} stock positions; narrow the filters.`,
            );
          const id = planId;
          await tx.cycleCount.create({
            data: {
              id,
              warehouseId: context.warehouseId!,
              status: 'PLANNED',
              snapshotAt: new Date(),
              movementCutoffRef: `plan:${randomUUID()}`,
              assignedToPlatformUserId: input.assigneeId,
              createReason: input.reason.trim(),
              countWindowStart: window.start,
              countWindowEnd: window.end,
              round: 1,
            },
          });
          for (const row of rows)
            await tx.cycleCountLine.create({
              data: {
                id: randomUUID(),
                cycleCountId: id,
                tenantId: row.tenant_id,
                warehouseId: context.warehouseId!,
                stockId: row.id,
                expectedQty: Number(row.on_hand_qty),
                reviewStatus: 'PENDING',
              },
            });
          return { id, version: 1, status: 'PLANNED', lineCount: rows.length };
        },
      );
    }).catch((error: unknown) => {
      throw this.countConflict(error);
    });
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `count-assigned:${planId}:1:${input.assigneeId}`,
        topic: 'count.assigned',
        warehouseId: context.warehouseId ?? undefined,
        recipientUserId: input.assigneeId,
        payload: {
          countId: planId,
          round: 1,
          assigneeId: input.assigneeId,
          status: res.status,
        },
      })
      .catch(() => undefined);
    return res;
  }
  /** UC-57: reassignment stays with the Manager and never rewrites captured observations. */
  async assignCount(
    id: string,
    input: CountAssignmentDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    const res = await this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const c = await this.count(tx, id, context);
      await this.assertCountAssignee(tx, input.assigneeId, context);
      return this.countJournal(tx, context, 'ASSIGN', id, input, async () => {
        assertWorkflowVersion(c.version, input.expectedVersion);
        if (!['PLANNED', 'COUNTING'].includes(c.status))
          throw inventoryError(
            'INVALID_STATE',
            'Assignment is fixed once observations are submitted.',
          );
        if (
          c.orcaCycleCountLineCycleCountId.some((l) => l.observedQty !== null)
        )
          throw inventoryError(
            'INVALID_STATE',
            'Captured observations cannot change hands; resnapshot first.',
          );
        await tx.cycleCount.update({
          where: { id },
          data: {
            assignedToPlatformUserId: input.assigneeId,
            reviewReason: input.reason.trim(),
            version: { increment: 1 },
          },
        });
        return { id, version: c.version + 1, status: c.status };
      });
    });
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `count-assigned:${id}:v${res.version}:${input.assigneeId}`,
        topic: 'count.assigned',
        warehouseId: context.warehouseId ?? undefined,
        recipientUserId: input.assigneeId,
        payload: {
          countId: id,
          assigneeId: input.assigneeId,
          status: res.status,
        },
      })
      .catch(() => undefined);
    return res;
  }
  async countEvidence(
    id: string,
    lineId: string,
    input: WorkflowEvidenceDto,
    context: OrcaRlsContext,
  ) {
    await this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const c = await this.count(tx, id, context);
      if (
        !c.orcaCycleCountLineCycleCountId.some((l) => l.id === lineId) ||
        !['PLANNED', 'COUNTING'].includes(c.status)
      )
        throw inventoryError(
          'INVALID_SOURCE',
          'Open assigned count line required.',
        );
    });
    return workflowStorage(this.storage).signUpload(
      workflowEvidenceObject(
        context.warehouseId ?? '',
        lineId,
        this.actor(context),
        input,
      ),
    );
  }
  async observe(
    id: string,
    input: CountObservationDto,
    context: OrcaRlsContext,
  ) {
    if (
      !Number.isSafeInteger(input.observedQty) ||
      input.observedQty < 0 ||
      input.observedQty > 1000000
    )
      throw inventoryError(
        'INVALID_QUANTITY',
        'Whole nonnegative count required.',
      );
    await this.run(context, ['WAREHOUSE_STAFF'], (tx) =>
      this.count(tx, id, context),
    );
    const evidence = workflowEvidenceObject(
      context.warehouseId ?? '',
      input.lineId,
      this.actor(context),
      input.evidence,
    );
    await workflowStorage(this.storage).verify(evidence);
    const res = await this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const c = await this.count(tx, id, context);
      const line = c.orcaCycleCountLineCycleCountId.find(
        (l) => l.id === input.lineId,
      );
      if (!line) throw inventoryError('NOT_FOUND', 'Count line unavailable.');
      // The scanned bin/SKU/lot are re-checked on the server; a wrong label never records a count.
      this.assertCountScan(line, input);
      return this.countJournal(tx, context, 'OBSERVE', id, input, async () => {
        assertWorkflowVersion(c.version, input.expectedVersion);
        if (
          !['PLANNED', 'COUNTING'].includes(c.status) ||
          line.observedQty !== null
        )
          throw inventoryError(
            'INVALID_STATE',
            'Physical observation is immutable; request a new snapshot.',
          );
        await tx.cycleCountLine.update({
          where: { id: line.id },
          data: {
            observedQty: input.observedQty,
            varianceQty: input.observedQty - line.expectedQty,
            evidenceKey: evidence.objectKey,
            evidenceMetadata: { ...evidence },
          },
        });
        const complete = c.orcaCycleCountLineCycleCountId.every(
          (l) => l.id === line.id || l.observedQty !== null,
        );
        await tx.cycleCount.update({
          where: { id },
          data: {
            status: complete ? 'REVIEW' : 'COUNTING',
            version: { increment: 1 },
          },
        });
        return {
          id,
          version: c.version + 1,
          status: complete ? 'REVIEW' : 'COUNTING',
        };
      });
    });
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `count-observed:${id}:${input.lineId}:v${res.version}`,
        topic: 'count.observed',
        warehouseId: context.warehouseId ?? undefined,
        payload: {
          countId: id,
          lineId: input.lineId,
          status: res.status,
        },
      })
      .catch(() => undefined);
    return res;
  }
  async reviewCount(
    id: string,
    input: WorkflowReviewDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    let assigneeId: string | null = null;
    const res = await this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const c = await this.count(tx, id, context);
      assigneeId = c.assignedToPlatformUserId;
      if (!c.orcaCycleCountLineCycleCountId.length)
        throw inventoryError('INVALID_SOURCE', 'Count lines required.');
      return this.countJournal(tx, context, 'REVIEW', id, input, async () => {
        assertWorkflowVersion(c.version, input.expectedVersion);
        if (
          c.status !== 'REVIEW' ||
          c.orcaCycleCountLineCycleCountId.some(
            (l) => l.observedQty === null || !l.evidenceKey,
          )
        )
          throw inventoryError(
            'INVALID_STATE',
            'Verified submitted observations required.',
          );
        const approved = input.decision === 'APPROVE';
        await tx.cycleCountLine.updateMany({
          where: { cycleCountId: id },
          data: { reviewStatus: approved ? 'APPROVED' : 'REJECTED' },
        });
        await tx.cycleCount.update({
          where: { id },
          data: {
            status: approved ? 'APPROVED' : 'REVIEW',
            approvedByPlatformUserId: approved ? this.actor(context) : null,
            reviewReason: input.reason.trim(),
            version: { increment: 1 },
          },
        });
        return {
          id,
          version: c.version + 1,
          status: approved ? 'APPROVED' : 'REVIEW',
        };
      });
    });
    if (input.decision !== 'APPROVE') {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `count-recount-review:${id}:v${res.version}`,
          topic: 'count.recount_requested',
          warehouseId: context.warehouseId ?? undefined,
          recipientUserId: assigneeId,
          payload: {
            countId: id,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async resnapshot(
    id: string,
    input: WorkflowReviewDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    let assigneeId: string | null = null;
    const res = await this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const c = await this.count(tx, id, context);
      assigneeId = c.assignedToPlatformUserId;
      if (!c.orcaCycleCountLineCycleCountId.length)
        throw inventoryError('INVALID_SOURCE', 'Count lines required.');
      return this.countJournal(
        tx,
        context,
        'RESNAPSHOT',
        id,
        input,
        async () => {
          assertWorkflowVersion(c.version, input.expectedVersion);
          if (c.status === 'POSTED')
            throw inventoryError(
              'INVALID_STATE',
              'Posted count cannot be rewritten.',
            );
          // Observations and review of the previous round stay in the immutable journal above.
          const previous = c.orcaCycleCountLineCycleCountId.map((l) => ({
            id: l.id,
            expectedQty: l.expectedQty,
            observedQty: l.observedQty,
            evidenceKey: l.evidenceKey,
            reviewStatus: l.reviewStatus,
          }));
          for (const l of c.orcaCycleCountLineCycleCountId) {
            await tx.$queryRaw`SELECT id FROM inventory_stocks WHERE id=${l.stockId}::uuid FOR UPDATE`;
            const stock = await tx.inventoryStock.findUniqueOrThrow({
              where: { id: l.stockId },
            });
            await tx.cycleCountLine.update({
              where: { id: l.id },
              data: {
                expectedQty: stock.onHandQty,
                observedQty: null,
                varianceQty: null,
                evidenceKey: null,
                evidenceMetadata: Prisma.DbNull,
                reviewStatus: 'PENDING',
              },
            });
          }
          await tx.cycleCount.update({
            where: { id },
            data: {
              status: 'PLANNED',
              snapshotAt: new Date(),
              round: c.round + 1,
              approvedByPlatformUserId: null,
              reviewReason: input.reason.trim(),
              version: { increment: 1 },
            },
          });
          return {
            id,
            version: c.version + 1,
            status: 'PLANNED',
            round: c.round + 1,
            previous,
          };
        },
      );
    });
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `count-recount:${id}:r${res.round}`,
        topic: 'count.recount_requested',
        warehouseId: context.warehouseId ?? undefined,
        recipientUserId: assigneeId,
        payload: {
          countId: id,
          round: res.round,
          status: res.status,
        },
      })
      .catch(() => undefined);
    return res;
  }
  /** UC-59: the Manager posts the reviewed plan; Staff never post a count adjustment. */
  async postCount(
    id: string,
    input: WorkflowCommandDto,
    context: OrcaRlsContext,
  ) {
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const c = await this.count(tx, id, context);
      if (!c.orcaCycleCountLineCycleCountId.length)
        throw inventoryError('INVALID_SOURCE', 'Count lines required.');
      return this.countJournal(tx, context, 'POST', id, input, async () => {
        assertWorkflowVersion(c.version, input.expectedVersion);
        if (
          c.status !== 'APPROVED' ||
          c.approvedByPlatformUserId !== this.actor(context)
        )
          throw inventoryError(
            'APPROVAL_REQUIRED',
            'Manager approval required before posting.',
          );
        for (const line of c.orcaCycleCountLineCycleCountId)
          await this.inventory.adjust(
            {
              tenantId: line.tenantId,
              warehouseId: c.warehouseId,
              operationKey: `count-post:${line.id}:${c.round}:${c.version}`,
              stockId: line.stockId,
              cycleCountLineId: line.id,
            },
            context,
            tx,
          );
        await tx.cycleCount.update({
          where: { id },
          data: {
            status: 'POSTED',
            postedAt: new Date(),
            version: { increment: 1 },
          },
        });
        return { id, version: c.version + 1, status: 'POSTED' };
      });
    });
  }
  /**
   * Platform/warehouse-owned idempotency journal for a plan that may mix sellers: the command
   * identity never inherits the tenant of its first line.
   */
  private async countJournal<T>(
    tx: Prisma.TransactionClient,
    context: OrcaRlsContext,
    kind: string,
    cycleCountId: string | null,
    input: { operationId: string },
    work: () => Promise<T>,
  ): Promise<T> {
    workflowOperationId(input.operationId);
    if (context.actorScope !== 'PLATFORM' || !context.warehouseId)
      throw inventoryError('FORBIDDEN', 'Warehouse actor required.');
    const warehouseId = context.warehouseId;
    const actorId = context.platformUserId;
    const requestHash = createHash('sha256')
      .update(
        canonicalWorkflow({
          kind,
          input,
          actorId,
          warehouseId,
          // A plan has no resource reference before it exists; the create intent is the payload.
          cycleCountId: kind === 'CREATE' ? null : cycleCountId,
        }),
      )
      .digest('hex');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'count:' + warehouseId + ':' + input.operationId},0))`;
    const prior = await tx.cycleCountOperation.findUnique({
      where: {
        warehouseId_operationId: {
          warehouseId,
          operationId: input.operationId,
        },
      },
    });
    if (prior) {
      if (prior.requestHash !== requestHash || prior.kind !== kind)
        throw inventoryError(
          'IDEMPOTENCY_CONFLICT',
          'This operation reference has different immutable content.',
        );
      return prior.result as T;
    }
    const result = await work();
    await tx.cycleCountOperation.create({
      data: {
        warehouseId,
        operationId: input.operationId,
        kind,
        cycleCountId,
        actorPlatformUserId: actorId,
        requestHash,
        result: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
      },
    });
    return result;
  }
  private boundedList(
    values: readonly string[] | undefined,
    limit: number,
    label: string,
  ): string[] {
    if (!values) return [];
    if (!Array.isArray(values) || values.length > limit)
      throw inventoryError(
        'INVALID_SOURCE',
        `At most ${limit} ${label} filters are allowed.`,
      );
    const unique = [...new Set(values.map((v) => String(v).trim()))].filter(
      Boolean,
    );
    if (unique.length !== values.length)
      throw inventoryError('INVALID_SOURCE', 'Filter values must be unique.');
    if (unique.some((v) => v.length === 0 || v.length > 64))
      throw inventoryError('INVALID_SOURCE', 'Filter values must be bounded.');
    return unique;
  }
  private countWindow(start?: string, end?: string) {
    if (!start && !end) return { start: null, end: null };
    if (!start || !end)
      throw inventoryError(
        'INVALID_SOURCE',
        'A count window needs both a start and an end.',
      );
    const from = new Date(start);
    const to = new Date(end);
    if (
      Number.isNaN(from.getTime()) ||
      Number.isNaN(to.getTime()) ||
      from >= to
    )
      throw inventoryError('INVALID_SOURCE', 'The count window is invalid.');
    return { start: from, end: to };
  }
  private async assertCountAssignee(
    tx: Prisma.TransactionClient,
    assigneeId: string,
    context: OrcaRlsContext,
  ) {
    const [row] = await tx.$queryRaw<{ allowed: boolean }[]>`
      SELECT public.orca_putaway_staff(${assigneeId}::uuid,${context.warehouseId ?? null}::uuid) AS allowed`;
    if (!row?.allowed)
      throw inventoryError(
        'INVALID_SOURCE',
        'The assignee must be an active Staff member of this warehouse.',
      );
  }
  /** The scanned bin, SKU and lot must match the snapshotted line before a quantity is recorded. */
  private assertCountScan(
    line: {
      orcaStock: {
        product: { sku: string };
        orcaBin: { code: string } | null;
        orcaLot: { lotCode: string } | null;
      };
    },
    input: CountObservationDto,
  ) {
    const normalize = (value: unknown) =>
      typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (
      normalize(input.binScan) !==
      normalize(line.orcaStock.orcaBin?.code ?? null)
    )
      throw inventoryError(
        'SCAN_MISMATCH',
        'The scanned bin does not match the count line.',
      );
    if (normalize(input.skuScan) !== normalize(line.orcaStock.product.sku))
      throw inventoryError(
        'SCAN_MISMATCH',
        'The scanned SKU does not match the count line.',
      );
    const lotCode = line.orcaStock.orcaLot?.lotCode ?? null;
    if (normalize(input.lotScan) !== normalize(lotCode))
      throw inventoryError(
        'SCAN_MISMATCH',
        'The scanned lot does not match the count line.',
      );
  }
  private countConflict(error: unknown) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    )
      return inventoryError(
        'COUNT_OVERLAP',
        'An active count already covers this stock position.',
      );
    return error;
  }
  private async disposition(
    tx: Prisma.TransactionClient,
    id: string,
    context: OrcaRlsContext,
  ) {
    await tx.$queryRaw`SELECT id FROM stock_disposition_requests WHERE id=${id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    if (context.action === 'inventory.update')
      await tx.$queryRaw`SELECT l.id FROM product_lots l JOIN stock_disposition_requests d ON d.tenant_id=l.tenant_id AND d.lot_id=l.id WHERE d.id=${id}::uuid AND d.warehouse_id=${context.warehouseId}::uuid FOR SHARE OF l`;
    const d = await tx.stockDispositionRequest.findFirst({
      where: { id, warehouseId: context.warehouseId },
      include: {
        orcaStock: {
          include: {
            product: { select: { sku: true } },
            orcaBin: { select: { code: true } },
          },
        },
        orcaLot: { select: { lotCode: true, status: true, expiresOn: true } },
      },
    });
    if (!d) throw inventoryError('NOT_FOUND', 'Disposition unavailable.');
    return d;
  }
  private authority(d: StockDispositionRequest, lotStatus: string) {
    if (d.authorizationMode === 'CONSENT') {
      if (!d.consentedByUserId || !d.consentedAt)
        throw inventoryError(
          'CONSENT_REQUIRED',
          'Explicit Owner consent required.',
        );
    } else if (
      !d.consentedByUserId ||
      !d.policyExpiresAt ||
      d.policyExpiresAt <= new Date() ||
      !['EXPIRED', 'RECALLED'].includes(d.policyExceptionCode ?? '') ||
      lotStatus !== d.policyExceptionCode
    )
      throw inventoryError(
        'POLICY_EXPIRED',
        'Owner policy does not authorize the current lot.',
      );
  }
  async dispositions(context: OrcaRlsContext, cursor?: string) {
    return this.run(
      context,
      ['SELLER_OWNER', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
      async (tx) => {
        const rows = await tx.stockDispositionRequest.findMany({
          where: {
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId, warehouseId: context.warehouseId }
              : { warehouseId: context.warehouseId }),
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          include: {
            orcaLot: { select: { lotCode: true } },
            orcaStock: {
              select: {
                product: { select: { sku: true } },
                orcaBin: { select: { code: true } },
              },
            },
          },
          orderBy: { id: 'asc' },
          take: 51,
        });
        return {
          items: rows.slice(0, 50).map((d) => ({
            id: d.id,
            version: d.version,
            status: d.status,
            qty: d.requestedQty,
            executedQty: d.executedQty,
            reason: d.reason,
            reviewReason: d.reviewReason,
            authorizationMode: d.authorizationMode,
            policyExceptionCode: d.policyExceptionCode,
            policyExpiresAt: d.policyExpiresAt?.toISOString() ?? null,
            sku: d.orcaStock?.product.sku,
            binCode: d.orcaStock?.orcaBin?.code,
            lotCode: d.orcaLot.lotCode,
            hasEvidence: !!d.evidenceKey,
          })),
          nextCursor: rows.length > 50 ? rows[49]?.id : null,
        };
      },
    );
  }
  async requestDisposal(input: DispositionRequestDto, context: OrcaRlsContext) {
    workflowQuantity(input.qty);
    workflowReason(input.reason);
    let meta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(context, ['SELLER_OWNER'], async (tx) => {
      const stock = await tx.inventoryStock.findFirst({
        where: {
          id: input.stockId,
          tenantId: context.tenantId,
          warehouseId: context.warehouseId,
          positionKind: 'LOT_BIN',
        },
        include: { orcaLot: true },
      });
      if (
        !stock?.lotId ||
        !stock.warehouseId ||
        !stock.orcaLot ||
        stock.availableQty < input.qty
      )
        throw inventoryError('INVALID_SOURCE', 'Available lot stock required.');
      meta = { tenantId: stock.tenantId, warehouseId: stock.warehouseId };
      return workflowJournal(
        tx,
        context,
        stock.tenantId,
        stock.warehouseId,
        'disposal.request',
        input,
        async () => {
          const policy = input.authorizationMode === 'POLICY';
          const deadline = input.policyExpiresAt
            ? new Date(input.policyExpiresAt)
            : null;
          if (
            policy &&
            (!deadline ||
              deadline <= new Date() ||
              stock.orcaLot?.status !== input.policyExceptionCode)
          )
            throw inventoryError(
              'POLICY_EXPIRED',
              'A future bounded policy for this expired/recalled lot is required.',
            );
          const d = await tx.stockDispositionRequest.create({
            data: {
              tenantId: stock.tenantId,
              warehouseId: stock.warehouseId!,
              stockId: stock.id,
              lotId: stock.lotId!,
              requestedQty: input.qty,
              executedQty: 0,
              action: 'DESTROY',
              reason: input.reason.trim(),
              authorizationMode: input.authorizationMode,
              consentedByUserId: context.sellerUserId,
              consentedAt: policy ? null : new Date(),
              policyExceptionCode: policy ? input.policyExceptionCode : null,
              policyExpiresAt: policy ? deadline : null,
            },
          });
          return { id: d.id, version: d.version, status: d.status };
        },
      );
    });
    const scopeMeta = meta as { tenantId: string; warehouseId: string } | null;
    if (scopeMeta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `disposal-requested:${res.id}`,
          topic: 'disposal.requested',
          tenantId: scopeMeta.tenantId,
          warehouseId: scopeMeta.warehouseId,
          payload: {
            disposalId: res.id,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async reviewDisposal(
    id: string,
    input: WorkflowReviewDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    let meta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const d = await this.disposition(tx, id, context);
      meta = { tenantId: d.tenantId, warehouseId: d.warehouseId };
      return workflowJournal(
        tx,
        context,
        d.tenantId,
        d.warehouseId,
        'disposal.review',
        input,
        async () => {
          assertWorkflowVersion(d.version, input.expectedVersion);
          if (d.status !== 'REQUESTED')
            throw inventoryError('INVALID_STATE', 'Pending request required.');
          if (input.decision === 'APPROVE') this.authority(d, d.orcaLot.status);
          const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
          await tx.stockDispositionRequest.update({
            where: { id },
            data: {
              status,
              reviewReason: input.reason.trim(),
              approvedByPlatformUserId:
                status === 'APPROVED' ? this.actor(context) : null,
              version: { increment: 1 },
            },
          });
          return { id, version: d.version + 1, status };
        },
      );
    });
    const scopeMeta = meta as { tenantId: string; warehouseId: string } | null;
    if (scopeMeta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `disposal-reviewed:${id}:v${res.version}`,
          topic: 'disposal.reviewed',
          tenantId: scopeMeta.tenantId,
          warehouseId: scopeMeta.warehouseId,
          payload: {
            disposalId: id,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async revokeDisposal(
    id: string,
    input: WorkflowCommandDto,
    context: OrcaRlsContext,
  ) {
    let meta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(context, ['SELLER_OWNER'], async (tx) => {
      const d = await this.disposition(tx, id, context);
      meta = { tenantId: d.tenantId, warehouseId: d.warehouseId };
      return workflowJournal(
        tx,
        context,
        d.tenantId,
        d.warehouseId,
        'disposal.revoke',
        input,
        async () => {
          assertWorkflowVersion(d.version, input.expectedVersion);
          if (!['REQUESTED', 'APPROVED'].includes(d.status))
            throw inventoryError(
              'INVALID_STATE',
              'Only unexecuted authorization may be revoked.',
            );
          await tx.stockDispositionRequest.update({
            where: { id },
            data: { status: 'REVOKED', version: { increment: 1 } },
          });
          return { id, version: d.version + 1, status: 'REVOKED' };
        },
      );
    });
    const scopeMeta = meta as { tenantId: string; warehouseId: string } | null;
    if (scopeMeta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `disposal-revoked:${id}:v${res.version}`,
          topic: 'disposal.revoked',
          tenantId: scopeMeta.tenantId,
          warehouseId: scopeMeta.warehouseId,
          payload: {
            disposalId: id,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async disposalEvidence(
    id: string,
    input: WorkflowEvidenceDto,
    context: OrcaRlsContext,
  ) {
    await this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const d = await this.disposition(tx, id, context);
      if (d.status !== 'APPROVED')
        throw inventoryError('APPROVAL_REQUIRED', 'Approved request required.');
    });
    return workflowStorage(this.storage).signUpload(
      workflowEvidenceObject(
        context.warehouseId ?? '',
        id,
        this.actor(context),
        input,
      ),
    );
  }
  async executeDisposal(
    id: string,
    input: DispositionConfirmDto,
    context: OrcaRlsContext,
  ) {
    await this.run(context, ['WAREHOUSE_STAFF'], (tx) =>
      this.disposition(tx, id, context),
    );
    const evidence = workflowEvidenceObject(
      context.warehouseId ?? '',
      id,
      this.actor(context),
      input.evidence,
    );
    await workflowStorage(this.storage).verify(evidence);
    let meta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const d = await this.disposition(tx, id, context);
      meta = { tenantId: d.tenantId, warehouseId: d.warehouseId };
      return workflowJournal(
        tx,
        context,
        d.tenantId,
        d.warehouseId,
        'disposal.execute',
        input,
        async () => {
          assertWorkflowVersion(d.version, input.expectedVersion);
          if (d.status !== 'APPROVED')
            throw inventoryError(
              'APPROVAL_REQUIRED',
              'Current Manager approval required.',
            );
          this.authority(d, d.orcaLot.status);
          if (
            input.binScan !== d.orcaStock?.orcaBin?.code ||
            input.skuScan !== d.orcaStock.product.sku ||
            input.lotScan !== d.orcaLot.lotCode
          )
            throw inventoryError(
              'SCAN_MISMATCH',
              'Scan bin, SKU and lot exactly.',
            );
          await this.restoration.dispose(
            {
              tenantId: d.tenantId,
              warehouseId: d.warehouseId,
              operationKey: `dispose:${id}`,
              requestId: id,
            },
            context,
            tx,
          );
          await tx.stockDispositionRequest.update({
            where: { id },
            data: {
              status: 'EXECUTED',
              executedQty: d.requestedQty,
              evidenceKey: evidence.objectKey,
              executionMetadata: { ...evidence, actorId: this.actor(context) },
              version: { increment: 1 },
            },
          });
          try {
            await tx.$executeRaw`SELECT public.orca_disposal_intent(${id}::uuid)`;
          } catch (error) {
            if (
              error instanceof Prisma.PrismaClientKnownRequestError &&
              error.code === 'P2010' &&
              error.meta?.['code'] === '23514'
            )
              throw inventoryError(
                'DISPOSAL_TARIFF_REQUIRED',
                'Configure a current contracted DISPOSAL tariff before executing this request.',
              );
            throw error;
          }
          return { id, version: d.version + 1, status: 'EXECUTED' };
        },
      );
    });
    const scopeMeta = meta as { tenantId: string; warehouseId: string } | null;
    if (scopeMeta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `disposal-executed:${id}:v${res.version}`,
          topic: 'disposal.executed',
          tenantId: scopeMeta.tenantId,
          warehouseId: scopeMeta.warehouseId,
          payload: {
            disposalId: id,
            status: res.status,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }
  async putbacks(context: OrcaRlsContext, cursor?: string) {
    return this.run(
      context,
      ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
      async (tx) => {
        const manager = await this.manager(tx);
        const tasks = await tx.putawayTask.findMany({
          where: {
            taskKind: 'PUTBACK',
            warehouseId: context.warehouseId,
            ...(!manager
              ? { assignedToPlatformUserId: this.actor(context) }
              : {}),
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          include: {
            orcaLot: { include: { orcaProduct: { select: { sku: true } } } },
            orcaToBin: { select: { code: true } },
          },
          orderBy: { id: 'asc' },
          take: 51,
        });
        return {
          items: tasks.slice(0, 50).map((t) => ({
            id: t.id,
            version: t.version,
            status: t.status,
            qty: t.qty,
            binCode: t.orcaToBin.code,
            lotCode: t.orcaLot.lotCode,
            sku: t.orcaLot.orcaProduct.sku,
          })),
          nextCursor: tasks.length > 50 ? tasks[49]?.id : null,
        };
      },
    );
  }
  async requestPutback(input: PutbackRequestDto, context: OrcaRlsContext) {
    workflowQuantity(input.qty);
    workflowReason(input.reason);
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const [source] = await tx.$queryRaw<
        PutbackSource[]
      >`SELECT * FROM public.orca_putback_source(${input.pickConfirmationId}::uuid,${context.warehouseId}::uuid)`;
      if (!source)
        throw inventoryError(
          'INVALID_SOURCE',
          'Confirmed picking from a safely cancelled parcel is required.',
        );
      return workflowJournal(
        tx,
        context,
        source.tenantId,
        context.warehouseId ?? '',
        'putback.request',
        input,
        async () => {
          const [staff] = await tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT public.orca_putaway_staff(${input.assigneeId}::uuid,${context.warehouseId}::uuid) AS allowed`;
          if (
            !staff?.allowed ||
            !(await tx.binLocation.findFirst({
              where: {
                id: input.toBinId,
                warehouseId: context.warehouseId,
                isActive: true,
              },
            }))
          )
            throw inventoryError(
              'INVALID_DESTINATION',
              'Active destination and assigned Staff required.',
            );
          const used = await tx.putawayTask.aggregate({
            where: {
              taskKind: 'PUTBACK',
              pickConfirmationId: input.pickConfirmationId,
              status: { not: 'CANCELLED' },
            },
            _sum: { qty: true },
          });
          if ((used._sum.qty ?? 0) + input.qty > source.qty)
            throw inventoryError(
              'INVALID_QUANTITY',
              'Putback exceeds confirmed picked quantity.',
            );
          const t = await tx.putawayTask.create({
            data: {
              tenantId: source.tenantId,
              warehouseId: context.warehouseId!,
              taskKind: 'PUTBACK',
              sourceRefType: 'pick_confirmation',
              sourceRefId: input.pickConfirmationId,
              pickConfirmationId: input.pickConfirmationId,
              lotId: source.lotId,
              fromBinId: source.binId,
              toBinId: input.toBinId,
              qty: input.qty,
              confirmedQty: 0,
              status: 'ASSIGNED',
              assignedToPlatformUserId: input.assigneeId,
              operationKey: `putback-plan:${input.operationId}`,
            },
          });
          return { id: t.id, version: t.version, status: t.status };
        },
      );
    });
  }
  async confirmPutback(
    id: string,
    input: PutbackConfirmDto,
    context: OrcaRlsContext,
  ) {
    return this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const t = await tx.putawayTask.findFirst({
        where: {
          id,
          taskKind: 'PUTBACK',
          warehouseId: context.warehouseId,
          assignedToPlatformUserId: this.actor(context),
        },
        include: {
          orcaLot: { include: { orcaProduct: { select: { sku: true } } } },
          orcaToBin: { select: { code: true } },
        },
      });
      if (!t)
        throw inventoryError('NOT_FOUND', 'Assigned putback unavailable.');
      return workflowJournal(
        tx,
        context,
        t.tenantId,
        t.warehouseId,
        'putback.confirm',
        input,
        async () => {
          assertWorkflowVersion(t.version, input.expectedVersion);
          if (
            input.binScan !== t.orcaToBin.code ||
            input.skuScan !== t.orcaLot.orcaProduct.sku ||
            input.lotScan !== t.orcaLot.lotCode
          )
            throw inventoryError(
              'SCAN_MISMATCH',
              'Scan destination bin, SKU and lot exactly.',
            );
          await this.restoration.putback(
            {
              tenantId: t.tenantId,
              warehouseId: t.warehouseId,
              operationKey: `putback:${id}`,
              taskId: id,
              expectedVersion: input.expectedVersion,
            },
            context,
            tx,
          );
          return { id, version: t.version + 1, status: 'COMPLETED' };
        },
      );
    });
  }

  async putbackOptions(context: OrcaRlsContext) {
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const sources = await tx.$queryRaw<
        { id: string; sku: string; lotCode: string; qty: number }[]
      >`SELECT * FROM public.orca_putback_options(${context.warehouseId}::uuid)`;
      const bins = await tx.binLocation.findMany({
        where: {
          warehouseId: context.warehouseId,
          isActive: true,
          orcaZone: {
            isActive: true,
            zoneType: { in: ['STORAGE', 'QUARANTINE'] },
          },
        },
        select: {
          id: true,
          code: true,
          orcaZone: { select: { zoneType: true } },
        },
        orderBy: { code: 'asc' },
        take: 500,
      });
      return {
        sources,
        bins: bins.map((b) => ({
          id: b.id,
          code: b.code,
          zoneType: b.orcaZone.zoneType,
        })),
      };
    });
  }
  async retargetPutback(
    id: string,
    input: PutbackRetargetDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    let meta: { tenantId: string; warehouseId: string } | null = null;
    const res = await this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const task = await tx.putawayTask.findFirst({
        where: { id, taskKind: 'PUTBACK', warehouseId: context.warehouseId },
      });
      if (!task?.pickConfirmationId)
        throw inventoryError('NOT_FOUND', 'Putback unavailable.');
      meta = { tenantId: task.tenantId, warehouseId: task.warehouseId };
      const [source] = await tx.$queryRaw<
        PutbackSource[]
      >`SELECT * FROM public.orca_putback_source(${task.pickConfirmationId}::uuid,${context.warehouseId}::uuid)`;
      if (!source)
        throw inventoryError('INVALID_SOURCE', 'Cancelled source unavailable.');
      return workflowJournal(
        tx,
        context,
        task.tenantId,
        task.warehouseId,
        'putback.retarget',
        input,
        async () => {
          const current = await tx.putawayTask.findUniqueOrThrow({
            where: { id },
          });
          assertWorkflowVersion(current.version, input.expectedVersion);
          if (current.status !== 'ASSIGNED' || current.confirmedQty !== 0)
            throw inventoryError(
              'INVALID_STATE',
              'Only pending putback may change destination.',
            );
          const [staff] = await tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT public.orca_putaway_staff(${input.assigneeId}::uuid,${context.warehouseId}::uuid) AS allowed`;
          if (
            !staff?.allowed ||
            !(await tx.binLocation.findFirst({
              where: {
                id: input.toBinId,
                warehouseId: context.warehouseId,
                isActive: true,
              },
            }))
          )
            throw inventoryError(
              'INVALID_DESTINATION',
              'Active bin and assigned Staff required.',
            );
          await tx.putawayTask.update({
            where: { id },
            data: {
              toBinId: input.toBinId,
              assignedToPlatformUserId: input.assigneeId,
              version: { increment: 1 },
            },
          });
          return { id, version: current.version + 1, status: 'ASSIGNED' };
        },
      );
    });
    const scopeMeta = meta as { tenantId: string; warehouseId: string } | null;
    if (scopeMeta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `putback-retargeted:${id}:v${res.version}`,
          topic: 'putback.retargeted',
          tenantId: scopeMeta.tenantId,
          warehouseId: scopeMeta.warehouseId,
          recipientUserId: input.assigneeId,
          payload: {
            putbackId: id,
            toBinId: input.toBinId,
            assigneeId: input.assigneeId,
          },
        })
        .catch(() => undefined);
    }
    return res;
  }

  async evidenceDownload(
    kind: 'count' | 'disposal',
    id: string,
    context: OrcaRlsContext,
  ) {
    const key = await this.run(
      context,
      ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
      async (tx) => {
        if (kind === 'disposal')
          return (await this.disposition(tx, id, context)).evidenceKey;
        const l = await tx.cycleCountLine.findFirst({
          where: { id, warehouseId: context.warehouseId },
        });
        if (!l) throw inventoryError('NOT_FOUND', 'Evidence unavailable.');
        await this.count(tx, l.cycleCountId, context);
        return l.evidenceKey;
      },
    );
    if (!key) throw inventoryError('NOT_FOUND', 'Evidence unavailable.');
    return workflowStorage(this.storage).signDownload(key);
  }
}
