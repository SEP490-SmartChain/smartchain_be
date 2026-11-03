import { Injectable, Optional } from '@nestjs/common';
import { Prisma, type StockDispositionRequest } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage } from '@orca/shared';
import { InventoryFacade } from '../domain/inventory-facade.types';
import { inventoryError } from '../domain/inventory-operation.errors';
import {
  assertWorkflowVersion,
  workflowEvidenceObject,
  workflowJournal,
  workflowQuantity,
  workflowReason,
  workflowRole,
  workflowStorage,
} from '../domain/workflow-command';
import {
  CountObservationDto,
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
            reviewReason: c.reviewReason,
            lines: c.orcaCycleCountLineCycleCountId.map((l) => ({
              id: l.id,
              sku: l.orcaStock.product.sku,
              lotCode: l.orcaStock.orcaLot?.lotCode,
              binCode: l.orcaStock.orcaBin?.code,
              observedQty: l.observedQty,
              reviewStatus: l.reviewStatus,
              hasEvidence: !!l.evidenceKey,
              ...(manager
                ? { expectedQty: l.expectedQty, varianceQty: l.varianceQty }
                : {}),
            })),
          })),
          nextCursor: rows.length > 50 ? rows[49]?.id : null,
        };
      },
    );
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
    return this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const c = await this.count(tx, id, context);
      const line = c.orcaCycleCountLineCycleCountId.find(
        (l) => l.id === input.lineId,
      );
      if (!line) throw inventoryError('NOT_FOUND', 'Count line unavailable.');
      return workflowJournal(
        tx,
        context,
        line.tenantId,
        c.warehouseId,
        'count.observe',
        input,
        async () => {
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
        },
      );
    });
  }
  async reviewCount(
    id: string,
    input: WorkflowReviewDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const c = await this.count(tx, id, context);
      const first = c.orcaCycleCountLineCycleCountId[0];
      if (!first)
        throw inventoryError('INVALID_SOURCE', 'Count lines required.');
      return workflowJournal(
        tx,
        context,
        first.tenantId,
        c.warehouseId,
        'count.review',
        input,
        async () => {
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
        },
      );
    });
  }
  async resnapshot(
    id: string,
    input: WorkflowReviewDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const c = await this.count(tx, id, context);
      const first = c.orcaCycleCountLineCycleCountId[0];
      if (!first)
        throw inventoryError('INVALID_SOURCE', 'Count lines required.');
      return workflowJournal(
        tx,
        context,
        first.tenantId,
        c.warehouseId,
        'count.resnapshot',
        input,
        async () => {
          assertWorkflowVersion(c.version, input.expectedVersion);
          if (c.status === 'POSTED')
            throw inventoryError(
              'INVALID_STATE',
              'Posted count cannot be rewritten.',
            );
          // Preserve prior observations and review in an immutable journal before taking a new snapshot.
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
              approvedByPlatformUserId: null,
              reviewReason: input.reason.trim(),
              version: { increment: 1 },
            },
          });
          return { id, version: c.version + 1, status: 'PLANNED', previous };
        },
      );
    });
  }
  async postCount(
    id: string,
    input: WorkflowCommandDto,
    context: OrcaRlsContext,
  ) {
    return this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const c = await this.count(tx, id, context);
      const first = c.orcaCycleCountLineCycleCountId[0];
      if (!first)
        throw inventoryError('INVALID_SOURCE', 'Count lines required.');
      return workflowJournal(
        tx,
        context,
        first.tenantId,
        c.warehouseId,
        'count.post',
        input,
        async () => {
          assertWorkflowVersion(c.version, input.expectedVersion);
          if (c.status !== 'APPROVED')
            throw inventoryError(
              'APPROVAL_REQUIRED',
              'Manager approval required.',
            );
          for (const line of c.orcaCycleCountLineCycleCountId)
            await this.inventory.adjust(
              {
                tenantId: line.tenantId,
                warehouseId: c.warehouseId,
                operationKey: `count-post:${line.id}:${c.version}`,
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
        },
      );
    });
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
    return this.run(context, ['SELLER_OWNER'], async (tx) => {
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
  }
  async reviewDisposal(
    id: string,
    input: WorkflowReviewDto,
    context: OrcaRlsContext,
  ) {
    workflowReason(input.reason);
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const d = await this.disposition(tx, id, context);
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
  }
  async revokeDisposal(
    id: string,
    input: WorkflowCommandDto,
    context: OrcaRlsContext,
  ) {
    return this.run(context, ['SELLER_OWNER'], async (tx) => {
      const d = await this.disposition(tx, id, context);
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
    return this.run(context, ['WAREHOUSE_STAFF'], async (tx) => {
      const d = await this.disposition(tx, id, context);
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
    return this.run(context, ['WAREHOUSE_MANAGER'], async (tx) => {
      const task = await tx.putawayTask.findFirst({
        where: { id, taskKind: 'PUTBACK', warehouseId: context.warehouseId },
      });
      if (!task?.pickConfirmationId)
        throw inventoryError('NOT_FOUND', 'Putback unavailable.');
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
