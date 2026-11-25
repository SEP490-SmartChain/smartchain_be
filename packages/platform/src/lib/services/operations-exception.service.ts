import { Inject, Injectable, Optional } from '@nestjs/common';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import type { Prisma, OperationalExceptionStatus } from '@prisma/client';
import { createHash } from 'node:crypto';
import {
  ApplicationError,
  OperationsRecoveryPort,
  OperationsCorrectionPort,
  RealtimeEventBusPort,
  type OperationsAddressCorrection,
  type OperationsRetryJob,
} from '@orca/shared';

function failure(
  code: string,
  message: string,
  category:
    | 'AUTHORIZATION'
    | 'NOT_FOUND'
    | 'CONFLICT'
    | 'VALIDATION' = 'CONFLICT',
): ApplicationError {
  return new ApplicationError({
    category,
    code: `OPERATIONS.${code}`,
    message,
  });
}

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const safeReason = (value: string): string =>
  /^[A-Z0-9_.-]{1,80}$/.test(value) ? value : 'OPERATIONS.UNCLASSIFIED';

export interface ExceptionQuery {
  readonly status?: OperationalExceptionStatus;
  readonly type?: 'ORDER' | 'DISPATCH' | 'PICK_WAVE' | 'QUEUE' | 'OTHER';
  readonly warehouseId?: string;
  readonly afterId?: string;
}
interface ExceptionSource {
  id: string;
  reference: string;
  sellerName: string | null;
  sourceStatus: string | null;
}

function exceptionType(
  aggregateType: string,
): NonNullable<ExceptionQuery['type']> {
  if (aggregateType.toLowerCase() === 'order') return 'ORDER';
  if (
    [
      'packing',
      'shipment',
      'package',
      'fulfillment_order',
      'dispatch',
    ].includes(aggregateType.toLowerCase())
  )
    return 'DISPATCH';
  if (aggregateType.toLowerCase() === 'pick_wave_request') return 'PICK_WAVE';
  return aggregateType.toLowerCase() === 'queue' ? 'QUEUE' : 'OTHER';
}

export interface ExceptionCommand {
  readonly operationId: string;
  readonly expectedVersion: number;
  readonly kind: 'NOTE' | 'ASSIGN' | 'RESOLVE' | 'RETRY';
  readonly note: string;
  readonly assignedToPlatformUserId?: string | null;
  readonly correction?: OperationsAddressCorrection;
}

@Injectable()
export class OperationsExceptionService {
  constructor(
    private readonly db: PrismaService,
    private readonly recovery: OperationsRecoveryPort,
    @Optional() private readonly corrections?: OperationsCorrectionPort,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async correctionSource(context: OrcaDatabaseContext, id: string) {
    const owner = this.corrections;
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'exception.update' ||
      !owner
    )
      throw failure(
        'FORBIDDEN',
        'Live Ops correction authority required.',
        'AUTHORIZATION',
      );
    const source = await this.db.withOrcaActor(context, async (tx) => {
      const [auth] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_exception_authorized(${id}::uuid,true) AS allowed`;
      if (!auth?.allowed)
        throw failure(
          'FORBIDDEN',
          'Live Ops resource scope required.',
          'AUTHORIZATION',
        );
      const row = await tx.operationalException.findFirst({ where: { id } });
      if (!row)
        throw failure(
          'NOT_FOUND',
          'The correction source is unavailable.',
          'NOT_FOUND',
        );
      return owner.read(tx, { ...context, action: 'exception.update' }, row);
    });
    const locations = await owner.locations();
    return { ...source, locations };
  }

  async list(context: OrcaDatabaseContext, query: ExceptionQuery) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'exception.read'
    )
      throw failure(
        'FORBIDDEN',
        'Exception read authority required.',
        'AUTHORIZATION',
      );
    return this.db.withOrcaActor(context, async (tx) => {
      const [auth] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_exception_reader() AS allowed`;
      if (!auth?.allowed)
        throw failure(
          'FORBIDDEN',
          'Current exception authority required.',
          'AUTHORIZATION',
        );
      const types: Record<NonNullable<ExceptionQuery['type']>, string[]> = {
        ORDER: ['order'],
        DISPATCH: [
          'packing',
          'shipment',
          'package',
          'fulfillment_order',
          'dispatch',
        ],
        PICK_WAVE: ['pick_wave_request'],
        QUEUE: ['queue'],
        OTHER: [],
      };
      const knownTypes = Object.values(types).flat();
      const rows = await tx.operationalException.findMany({
        where: {
          ...(query.status ? { status: query.status } : {}),
          ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
          ...(query.afterId ? { id: { gt: query.afterId } } : {}),
          ...(query.type
            ? {
                aggregateType:
                  query.type === 'OTHER'
                    ? { notIn: knownTypes }
                    : { in: types[query.type] },
              }
            : {}),
        },
        select: {
          id: true,
          warehouseId: true,
          aggregateType: true,
          reasonCode: true,
          status: true,
          version: true,
          assignedToPlatformUserId: true,
          createdAt: true,
          updatedAt: true,
        },
        orderBy: { id: 'asc' },
        take: 51,
      });
      const warehouses = await tx.$queryRaw<
        { id: string; name: string }[]
      >`SELECT * FROM public.orca_exception_warehouses()`;
      const sources = rows.length
        ? await tx.$queryRaw<
            ExceptionSource[]
          >`SELECT * FROM public.orca_exception_sources(${rows.slice(0, 50).map((row) => row.id)}::uuid[])`
        : [];
      const [health] = await tx.$queryRaw<
        {
          data: {
            status: 'NOT_READY' | 'AVAILABLE' | 'UNAVAILABLE' | 'PARTIAL';
            queuesScanned: number;
            checkedAt: string | null;
            lastSuccessAt: string | null;
          };
        }[]
      >`SELECT public.orca_operations_collection_status() AS data`;
      return {
        items: rows
          .slice(0, 50)
          .map(({ aggregateType, reasonCode, ...row }) => ({
            ...row,
            reference:
              sources.find((source) => source.id === row.id)?.reference ??
              `EX-${row.id.slice(0, 8)}`,
            sellerName:
              sources.find((source) => source.id === row.id)?.sellerName ??
              null,
            sourceStatus:
              sources.find((source) => source.id === row.id)?.sourceStatus ??
              null,
            type: exceptionType(aggregateType),
            reasonCode: safeReason(reasonCode),
          })),
        nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
        warehouses,
        collection: health?.data ?? {
          status: 'NOT_READY' as const,
          queuesScanned: 0,
          checkedAt: null,
          lastSuccessAt: null,
        },
      };
    });
  }

  async detail(context: OrcaDatabaseContext, id: string) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'exception.read'
    )
      throw failure(
        'FORBIDDEN',
        'Exception read authority required.',
        'AUTHORIZATION',
      );
    return this.db.withOrcaActor(context, async (tx) => {
      const row = await tx.operationalException.findFirst({
        where: { id },
        select: {
          id: true,
          warehouseId: true,
          aggregateType: true,
          reasonCode: true,
          status: true,
          version: true,
          assignedToPlatformUserId: true,
          resolutionRef: true,
          createdAt: true,
          updatedAt: true,
          operations: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 50,
            select: {
              id: true,
              operationId: true,
              actorId: true,
              kind: true,
              note: true,
              correctionEvidence: true,
              createdAt: true,
            },
          },
        },
      });
      if (!row)
        throw failure(
          'NOT_FOUND',
          'Exception is unavailable in the current scope.',
          'NOT_FOUND',
        );
      const [state] = await tx.$queryRaw<
        { resolved: boolean }[]
      >`SELECT public.orca_exception_business_resolved(${id}::uuid) AS resolved`;
      const assignees = await tx.$queryRaw<
        { id: string; name: string }[]
      >`SELECT * FROM public.orca_exception_assignees(${id}::uuid)`;
      const [source] = await tx.$queryRaw<
        ExceptionSource[]
      >`SELECT * FROM public.orca_exception_sources(ARRAY[${id}::uuid])`;
      const [correctionState] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_order_exception_can_correct(${id}::uuid) AS allowed`;
      const [retryState] =
        row.aggregateType.toLowerCase() === 'order'
          ? await tx.$queryRaw<
              { allowed: boolean }[]
            >`SELECT public.orca_order_exception_can_retry(${id}::uuid) AS allowed`
          : [];
      const { aggregateType, reasonCode, ...data } = row;
      const type = exceptionType(aggregateType);
      return {
        ...data,
        canCorrect: correctionState?.allowed === true,
        operations: data.operations.map(
          ({ correctionEvidence, ...operation }) => ({
            ...operation,
            kind: correctionEvidence ? 'CORRECT' : operation.kind,
          }),
        ),
        reference: source?.reference ?? `EX-${id.slice(0, 8)}`,
        sellerName: source?.sellerName ?? null,
        sourceStatus: source?.sourceStatus ?? null,
        reasonCode: safeReason(reasonCode),
        type,
        assignees,
        canRetry:
          row.status !== 'RESOLVED' &&
          state?.resolved !== true &&
          (type === 'ORDER'
            ? retryState?.allowed === true
            : ['DISPATCH', 'PICK_WAVE'].includes(type)),
        canResolve: row.status !== 'RESOLVED' && state?.resolved === true,
      };
    });
  }

  async command(
    context: OrcaDatabaseContext,
    id: string,
    command: ExceptionCommand,
  ): Promise<Prisma.JsonValue> {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'exception.update'
    )
      throw failure(
        'FORBIDDEN',
        'Ops exception authority required.',
        'AUTHORIZATION',
      );
    const note = command.note.trim();
    const supplied = command.correction;
    if (
      supplied &&
      (command.kind !== 'RETRY' ||
        !Number.isInteger(supplied.expectedOrderVersion) ||
        supplied.expectedOrderVersion < 1 ||
        typeof supplied.recipientAddress !== 'string' ||
        supplied.recipientAddress.trim().length < 5 ||
        supplied.recipientAddress.trim().length > 500 ||
        typeof supplied.toProvinceCode !== 'string' ||
        supplied.toProvinceCode.length < 1 ||
        supplied.toProvinceCode.length > 20 ||
        typeof supplied.toWardCode !== 'string' ||
        supplied.toWardCode.length < 1 ||
        supplied.toWardCode.length > 20)
    )
      throw failure(
        'INVALID_CORRECTION',
        'Provide a supported address and current order version.',
        'VALIDATION',
      );
    const correction = supplied
      ? {
          expectedOrderVersion: supplied.expectedOrderVersion,
          recipientAddress: supplied.recipientAddress.trim(),
          toProvinceCode: supplied.toProvinceCode,
          toWardCode: supplied.toWardCode,
        }
      : undefined;
    if (
      !uuid.test(command.operationId) ||
      !Number.isInteger(command.expectedVersion) ||
      command.expectedVersion < 1 ||
      note.length < 1 ||
      note.length > 2000 ||
      !['NOTE', 'ASSIGN', 'RESOLVE', 'RETRY'].includes(command.kind) ||
      (command.assignedToPlatformUserId != null &&
        !uuid.test(command.assignedToPlatformUserId)) ||
      (command.kind !== 'ASSIGN' &&
        command.assignedToPlatformUserId !== undefined)
    )
      throw failure(
        'INVALID_COMMAND',
        'Provide a valid operation, current version and investigation note.',
        'VALIDATION',
      );
    const hash = createHash('sha256')
      .update(
        JSON.stringify({
          kind: command.kind,
          expectedVersion: command.expectedVersion,
          note,
          assignedToPlatformUserId: command.assignedToPlatformUserId ?? null,
          correction: correction ?? null,
        }),
      )
      .digest('hex');
    // Fetch dictionary outside the transaction. A committed replay still wins
    // over a later dictionary outage/change after its live scope is rechecked.
    let correctionError: unknown;
    if (correction) {
      try {
        if (!this.corrections)
          throw failure(
            'CORRECTION_UNAVAILABLE',
            'Correction owner is unavailable.',
          );
        await this.corrections.validate(correction);
      } catch (error) {
        correctionError =
          error instanceof Error
            ? error
            : failure(
                'CORRECTION_UNAVAILABLE',
                'Administrative location validation is unavailable.',
              );
      }
    }
    let emittedMeta: {
      tenantId: string | null;
      warehouseId: string | null;
      orderId: string;
      hasRetry: boolean;
      corrected: boolean;
    } | null = null;
    const outcome = await this.db.withOrcaActor(context, async (tx) => {
      const [auth] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_exception_authorized(${id}::uuid,true) AS allowed`;
      if (!auth?.allowed)
        throw failure(
          'FORBIDDEN',
          'Current Ops authority and resource scope required.',
          'AUTHORIZATION',
        );
      await tx.$queryRaw`SELECT id FROM operational_exceptions WHERE id=${id}::uuid FOR UPDATE`;
      const row = await tx.operationalException.findFirst({ where: { id } });
      if (!row)
        throw failure(
          'NOT_FOUND',
          'Exception is unavailable in the current scope.',
          'NOT_FOUND',
        );
      const previous = await tx.exceptionOperation.findUnique({
        where: {
          exceptionId_operationId: {
            exceptionId: id,
            operationId: command.operationId,
          },
        },
      });
      if (previous) {
        if (
          previous.actorId !== context.platformUserId ||
          previous.requestHash !== hash
        )
          throw failure(
            'IDEMPOTENCY_CONFLICT',
            'This operation reference belongs to a different request.',
          );
        return previous.result;
      }
      if (row.version !== command.expectedVersion)
        throw failure(
          'STALE_VERSION',
          'Another operator updated this exception. Refresh before continuing.',
        );
      if (row.status === 'RESOLVED' && command.kind !== 'NOTE')
        throw failure(
          'ALREADY_RESOLVED',
          'This exception is already resolved.',
        );
      let status = row.status;
      let assignedToPlatformUserId = row.assignedToPlatformUserId;
      let resolutionRef = row.resolutionRef;
      let retryJob: OperationsRetryJob | undefined;
      let correctionEvidence: Prisma.InputJsonObject | undefined;
      if (command.kind === 'ASSIGN') {
        assignedToPlatformUserId = command.assignedToPlatformUserId ?? null;
        if (assignedToPlatformUserId) {
          const [target] = await tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT public.orca_exception_assignee_allowed(${id}::uuid,${assignedToPlatformUserId}::uuid) AS allowed`;
          if (!target?.allowed)
            throw failure(
              'ASSIGNEE_OUT_OF_SCOPE',
              'The assignee needs current Ops authority for this resource.',
            );
        }
        status = assignedToPlatformUserId ? 'ASSIGNED' : 'OPEN';
      }
      if (command.kind === 'RESOLVE') {
        const [source] = await tx.$queryRaw<
          { resolved: boolean }[]
        >`SELECT public.orca_exception_business_resolved(${id}::uuid) AS resolved`;
        if (!source?.resolved)
          throw failure(
            'BUSINESS_UNRESOLVED',
            'The source business operation must be resolved first.',
          );
        status = 'RESOLVED';
        resolutionRef = command.operationId;
      }
      if (command.kind === 'RETRY') {
        if (
          !['ORDER', 'DISPATCH', 'PICK_WAVE'].includes(
            exceptionType(row.aggregateType),
          )
        )
          throw failure(
            'RETRY_UNSUPPORTED',
            'This source needs investigation by its business owner.',
          );
        if (correction) {
          if (correctionError) throw correctionError;
          if (!this.corrections || row.aggregateType.toLowerCase() !== 'order')
            throw failure(
              'CORRECTION_UNAVAILABLE',
              'Only an editable blocked order may be corrected.',
            );
          const prepared = await this.corrections.apply(
            tx,
            { ...context, action: 'exception.update' },
            row,
            correction,
            command.operationId,
          );
          retryJob = prepared.job;
          correctionEvidence = prepared.evidence;
        } else
          retryJob = await this.recovery.recover(
            tx,
            { ...context, action: 'exception.update' },
            row,
          );
        status = 'ASSIGNED';
        assignedToPlatformUserId ??= context.platformUserId;
      }
      const updated = await tx.operationalException.updateMany({
        where: { id, version: command.expectedVersion },
        data: {
          status,
          assignedToPlatformUserId,
          resolutionRef,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1)
        throw failure(
          'STALE_VERSION',
          'Another operator updated this exception. Refresh before continuing.',
        );
      const result = {
        id,
        status,
        version: row.version + 1,
        operationId: command.operationId,
        outcome: command.kind === 'RETRY' ? 'QUEUED' : 'RECORDED',
      };
      await tx.exceptionOperation.create({
        data: {
          exceptionId: id,
          operationId: command.operationId,
          actorId: context.platformUserId,
          requestHash: hash,
          kind: command.kind,
          note,
          result,
          ...(retryJob ? { retryJob } : {}),
          ...(correctionEvidence ? { correctionEvidence } : {}),
        },
      });
      if (retryJob)
        await tx.outboxEvent.createMany({
          data: [
            {
              id: command.operationId,
              tenantId: row.tenantId,
              ownerScope: row.tenantId ? 'TENANT' : 'PLATFORM',
              warehouseId: row.warehouseId,
              aggregateType: 'exception',
              aggregateId: id,
              type: 'operations.retry_requested',
              payload: {
                schemaVersion: 1,
                operationId: command.operationId,
                exceptionId: id,
                job: retryJob,
              },
            },
          ],
        });
      emittedMeta = {
        tenantId: row.tenantId,
        warehouseId: row.warehouseId,
        orderId: row.aggregateId,
        hasRetry: Boolean(retryJob),
        corrected: Boolean(correctionEvidence),
      };
      return result;
    });
    const meta = emittedMeta as {
      tenantId: string | null;
      warehouseId: string | null;
      orderId: string;
      hasRetry: boolean;
      corrected: boolean;
    } | null;
    if (meta?.hasRetry) {
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    if (meta?.corrected && meta.tenantId) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `ops-order-corrected:${id}:${command.operationId}`,
          topic: 'order.exception_corrected',
          tenantId: meta.tenantId,
          warehouseId: meta.warehouseId ?? undefined,
          payload: {
            exceptionId: id,
            orderId: meta.orderId,
          },
        })
        .catch(() => undefined);
    }
    return outcome;
  }
}
