import { createHash } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  ApplicationError,
  RealtimeEventBusPort,
  operationsRecoveryResult,
} from '@orca/shared';
import { Prisma } from '@prisma/client';
import type { PickWaveDto } from '../dto/picking.dto';
import { pickError } from '../domain/pick-scan';
import { PickingService } from './picking.service';

interface WaveRequest {
  requestId: string;
  status: string;
  waveId: string | null;
  errorCode: string | null;
}
@Injectable()
export class PickWaveRequestService {
  async recoverException(tx: Prisma.TransactionClient, exceptionId: string) {
    const [result] = await tx.$queryRaw<
      { data: unknown }[]
    >`SELECT public.orca_pick_wave_exception_recover(${exceptionId}::uuid) AS data`;
    return operationsRecoveryResult(result?.data);
  }
  constructor(
    private readonly db: PrismaService,
    private readonly picking: PickingService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}
  async request(
    input: PickWaveDto,
    context: OrcaRlsContext,
  ): Promise<WaveRequest> {
    if (
      context.actorScope !== 'PLATFORM' ||
      !context.warehouseId ||
      context.action !== 'execution.create' ||
      context.tenantId
    )
      throw pickError(
        'FORBIDDEN',
        'Assigned Manager context is required.',
        'AUTHORIZATION',
      );
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          input.cutoffAt,
          input.assigneeId,
          context.platformUserId,
          context.warehouseId,
        ]),
      )
      .digest('hex');
    return this.db
      .withOrcaContext(context, async (tx) => {
        const [row] = await tx.$queryRaw<
          WaveRequest[]
        >`SELECT * FROM public.orca_pick_wave_request_create(${input.clientScanId}::uuid,${context.warehouseId}::uuid,${context.platformUserId}::uuid,${input.assigneeId}::uuid,${new Date(input.cutoffAt)}::timestamptz,${hash})`;
        if (!row)
          throw pickError(
            'FORBIDDEN',
            'A live assigned Manager and Staff are required.',
            'AUTHORIZATION',
          );
        return row;
      })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2010'
        ) {
          const code = error.meta?.['code'];
          if (code === '22023')
            throw pickError(
              'INVALID_CUTOFF',
              'Choose a cut-off within the preceding week.',
              'VALIDATION',
            );
          if (code === '23505')
            throw pickError(
              'IDEMPOTENCY_CONFLICT',
              'Request reference has different content.',
            );
          if (code === '42501')
            throw pickError(
              'FORBIDDEN',
              'Live warehouse Manager and Staff assignment required.',
              'AUTHORIZATION',
            );
        }
        throw error;
      });
  }
  async status(id: string, context: OrcaRlsContext): Promise<WaveRequest> {
    return this.db.withOrcaContext(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        WaveRequest[]
      >`SELECT * FROM public.orca_pick_wave_request_status(${id}::uuid)`;
      if (!row)
        throw pickError(
          'NOT_FOUND',
          'Request is outside this warehouse.',
          'NOT_FOUND',
        );
      return row;
    });
  }
  async pending(): Promise<{ id: string }[]> {
    return this.db.withSystemJobContext(
      'pick_wave_relay',
      'outbox.read',
      (tx) =>
        tx.$queryRaw<
          { id: string }[]
        >`SELECT * FROM public.orca_pick_wave_pending()`,
    );
  }
  async fail(id: string): Promise<void> {
    await this.db.withSystemJobContext(
      'pick_wave',
      'execution.create',
      (tx) =>
        tx.$executeRaw`SELECT public.orca_pick_wave_finish(${id}::uuid,NULL::uuid,'PICK.QUEUE_FAILED')`,
      { jobId: id },
    );
  }
  async process(id: string): Promise<void> {
    try {
      let emittedWave: {
        readonly waveId: string;
        readonly warehouseId: string;
        readonly assigneeId: string;
      } | null = null;
      await this.db.withSystemJobContext(
        'pick_wave',
        'execution.create',
        async (tx) => {
          const [request] = await tx.$queryRaw<
            {
              id: string;
              warehouseId: string;
              actorId: string;
              assigneeId: string;
              cutoffAt: Date;
            }[]
          >`SELECT * FROM public.orca_pick_wave_job(${id}::uuid)`;
          if (!request) return;
          const result = await this.picking.createWave(
            {
              clientScanId: request.id,
              assigneeId: request.assigneeId,
              cutoffAt: request.cutoffAt.toISOString(),
            },
            {
              actorScope: 'PLATFORM',
              platformUserId: request.actorId,
              warehouseId: request.warehouseId,
              action: 'execution.create',
            },
            tx,
          );
          const waveId =
            result && typeof result === 'object' && !Array.isArray(result)
              ? result['waveId']
              : null;
          if (typeof waveId !== 'string')
            throw pickError(
              'INVALID_WAVE_RESULT',
              'Wave result has no committed reference.',
            );
          await tx.$executeRaw`SELECT public.orca_pick_wave_finish(${id}::uuid,${waveId}::uuid,NULL::text)`;
          emittedWave = {
            waveId,
            warehouseId: request.warehouseId,
            assigneeId: request.assigneeId,
          };
        },
        { jobId: id },
      );
      if (emittedWave) {
        const wave = emittedWave as {
          readonly waveId: string;
          readonly warehouseId: string;
          readonly assigneeId: string;
        };
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `pick-wave-ready:${wave.waveId}`,
            topic: 'pick.wave_ready',
            warehouseId: wave.warehouseId,
            recipientUserId: wave.assigneeId,
            payload: {
              waveId: wave.waveId,
              waveCode: wave.waveId.slice(0, 8),
              warehouseId: wave.warehouseId,
            },
          })
          .catch(() => undefined);
      }
    } catch (error) {
      if (error instanceof ApplicationError && !error.retryable)
        await this.db.withSystemJobContext(
          'pick_wave',
          'execution.create',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_pick_wave_finish(${id}::uuid,NULL::uuid,${error.code})`,
          { jobId: id },
        );
      throw error;
    }
  }
}
