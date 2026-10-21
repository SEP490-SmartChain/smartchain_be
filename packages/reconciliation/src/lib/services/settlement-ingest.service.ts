import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { parseSettlementCsv } from '../domain/settlement-file';
import {
  buildSettlementRecord,
  type ShipmentExpectation,
} from '../domain/settlement-record';

export const SETTLEMENT_CHUNK_ROWS = 500;
const DEFAULT_TOLERANCE_VND = '500';

interface ClaimedBatch {
  readonly batch_id: string;
  readonly carrier_code: string;
  readonly checkpoint_row: number;
  readonly total_rows: number;
  readonly content: Uint8Array;
}

interface LookupRow {
  readonly tracking_number: string;
  readonly shipment_id: string | null;
  readonly tenant_id: string | null;
  readonly expected_cod_vnd: string;
  readonly expected_purchase_fee_vnd: string;
  readonly chargeable_weight_g: number;
  readonly matches: number;
}

/**
 * UC-138: reads a queued settlement file in bounded chunks. Each chunk commits its records and the
 * checkpoint together, so a restarted worker resumes at the next row without duplicating records.
 */
@Injectable()
export class SettlementIngestService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SettlementIngestService.name);
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env['NODE_ENV'] === 'test' || process.env['JEST_WORKER_ID'])
      return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 5000);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      while (await this.processNextChunk());
    } catch (error) {
      this.logger.error({
        event: 'settlement_ingest_failed',
        code:
          error instanceof ApplicationError
            ? error.code
            : 'RECONCILIATION.INGEST_FAILED',
      });
    } finally {
      this.isProcessing = false;
    }
  }

  private tolerance(): string {
    const value =
      this.config.get<string>('RECON_TOLERANCE_VND') ?? DEFAULT_TOLERANCE_VND;
    if (!/^(0|[1-9]\d{0,9})$/.test(value))
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'RECONCILIATION.INVALID_TOLERANCE',
        message: 'RECON_TOLERANCE_VND must be a non-negative integer.',
      });
    return value;
  }

  /** Processes at most one chunk; returns false when no batch has rows left. */
  async processNextChunk(): Promise<boolean> {
    const tolerance = this.tolerance();
    return this.prisma.withSystemJobContext(
      'reconciliation_ingest',
      'reconciliation.update',
      async (tx) => {
        const claimed = await tx.$queryRaw<
          ClaimedBatch[]
        >`SELECT * FROM orca_recon_next_batch()`;
        const batch = claimed[0];
        if (!batch) return false;
        const rows = parseSettlementCsv(batch.content).slice(
          batch.checkpoint_row,
          batch.checkpoint_row + SETTLEMENT_CHUNK_ROWS,
        );
        const first = rows[0];
        if (!first) return false;
        const lookups = await tx.$queryRaw<
          LookupRow[]
        >`SELECT * FROM orca_recon_lookup(${batch.batch_id}::uuid, ${rows.map((row) => row.waybill)}::text[])`;
        const byTracking = new Map(
          lookups.map((row) => [row.tracking_number, row]),
        );
        const records = rows.map((row) => {
          const found = byTracking.get(row.waybill);
          const expectation: ShipmentExpectation = {
            shipmentId: found?.shipment_id ?? null,
            tenantId: found?.tenant_id ?? null,
            expectedCodVnd: found?.expected_cod_vnd ?? '0',
            expectedPurchaseFeeVnd: found?.expected_purchase_fee_vnd ?? '0',
            chargeableWeightG: found?.chargeable_weight_g ?? 0,
            matches: found?.matches ?? 0,
          };
          return buildSettlementRecord(row, expectation, tolerance);
        });
        await tx.$queryRaw`SELECT orca_recon_store_chunk(${batch.batch_id}::uuid, ${first.rowNumber}::integer, ${JSON.stringify(records)}::jsonb)`;
        this.logger.log({
          event: 'settlement_chunk_stored',
          batchId: batch.batch_id,
          fromRow: first.rowNumber,
          rows: records.length,
        });
        return true;
      },
      { jobId: 'settlement-ingest' },
    );
  }
}
