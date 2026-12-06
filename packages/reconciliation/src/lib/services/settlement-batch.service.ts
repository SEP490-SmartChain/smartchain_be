import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ApplicationError, SettlementFileStorage } from '@orca/shared';

import {
  buildSettlementTemplateBuffer,
  isXlsxFile,
  xlsxBytesToSettlementCsvBytes,
} from '../domain/settlement-excel';
import { inspectSettlementFile } from '../domain/settlement-file';
import { settlementSchedule } from '../domain/settlement-calendar';

export interface SettlementBatchView {
  readonly id: string;
  readonly carrierCode: string;
  readonly fileName: string;
  readonly status: string;
  readonly totalRows: number;
  readonly processedRows: number;
  readonly matchedRows: number;
  readonly exceptionRows: number;
  /** Sums of every row of the file as the carrier reported it, in whole VND. */
  readonly collectedCodVnd: string;
  readonly feeVnd: string;
  readonly remittedVnd: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly dueForWeek: string;
  readonly reconDeadlineAt: string;
  readonly isLate: boolean;
}

export interface SettlementRecordView {
  readonly rowNumber: number;
  readonly trackingNumber: string;
  readonly matchStatus: string;
  readonly discrepancies: readonly string[];
  readonly expectedFeeVnd: string;
  readonly actualFeeVnd: string;
  readonly expectedCodVnd: string;
  readonly collectedCodVnd: string | null;
  readonly remittedCodVnd: string | null;
}

export interface SettlementCompletion {
  readonly batchId: string;
  readonly postedCount: number;
  readonly skippedAlreadyCredited: number;
  readonly creditedVnd: string;
}

interface BatchRow {
  readonly id: string;
  readonly carrier_code: string;
  readonly file_name: string;
  readonly status: string;
  readonly total_rows: number;
  readonly processed_rows: number;
  readonly matched: number;
  readonly exceptions: number;
  readonly created_at: Date;
  readonly completed_at: Date | null;
  readonly collected_cod_vnd: string;
  readonly fee_vnd: string;
  readonly remitted_vnd: string;
}

interface RecordRow {
  readonly row_number: number;
  readonly tracking_number: string;
  readonly match_status: string;
  readonly discrepancies: string[];
  readonly expected_fee_vnd: string;
  readonly actual_fee_vnd: string;
  readonly expected_cod_vnd: string;
  readonly collected_cod_vnd: string | null;
  readonly remitted_cod_vnd: string | null;
}

function failure(
  category: ConstructorParameters<typeof ApplicationError>[0]['category'],
  reason: string,
  message: string,
): ApplicationError {
  return new ApplicationError({
    category,
    code: `RECONCILIATION.${reason}`,
    message,
  });
}

/** Translates refusals raised by the SQL functions into stable domain errors. */
function mapDatabaseError(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  for (const reason of [
    'REMITTANCE_NOT_VERIFIED',
    'REMITTANCE_REFERENCE_CONFLICT',
    'REMITTANCE_INVALID',
  ]) {
    if (message.includes(reason))
      throw failure(
        reason === 'REMITTANCE_REFERENCE_CONFLICT'
          ? 'CONFLICT'
          : 'BUSINESS_RULE',
        reason,
        'Link sufficient verified bank evidence with a unique bank reference before posting COD.',
      );
  }
  if (message.includes('CARRIER_NOT_FOUND'))
    throw failure('NOT_FOUND', 'CARRIER_NOT_FOUND', 'Unknown carrier.');
  if (message.includes('BATCH_NOT_FOUND'))
    throw failure('NOT_FOUND', 'BATCH_NOT_FOUND', 'The batch is unavailable.');
  if (message.includes('BATCH_ALREADY_COMPLETED'))
    throw failure(
      'CONFLICT',
      'BATCH_ALREADY_COMPLETED',
      'The batch has already been completed and locked.',
    );
  if (message.includes('BATCH_NOT_READY'))
    throw failure(
      'BUSINESS_RULE',
      'BATCH_NOT_READY',
      'Wait until every row has been processed before completing the batch.',
    );
  throw error;
}

/**
 * UC-137/141/142 for the ORCA Accountant. Every read/write goes through SQL functions that re-check
 * the Accountant role; this service validates input and maps results.
 */
@Injectable()
export class SettlementBatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly files: SettlementFileStorage,
  ) {}

  async upload(
    context: OrcaDatabaseContext,
    carrierCode: string,
    fileName: string,
    bytes: Uint8Array,
  ): Promise<{ batchId: string; duplicate: boolean; totalRows: number }> {
    const normalizedBytes = isXlsxFile(fileName, bytes)
      ? await xlsxBytesToSettlementCsvBytes(bytes)
      : bytes;
    const summary = inspectSettlementFile(normalizedBytes);
    const checksum = createHash('sha256').update(normalizedBytes).digest('hex');
    const createContext = {
      ...context,
      action: 'reconciliation.create' as const,
    };
    try {
      const rows = await this.prisma.withOrcaActor(
        createContext,
        (tx) =>
          tx.$queryRaw<
            {
              result: {
                batchId: string;
                duplicate: boolean;
                fileReady: boolean;
                fileKey: string;
              };
            }[]
          >`SELECT orca_recon_create_batch(${carrierCode}, ${fileName}, ${checksum}, ${summary.totalRows}::integer, ${summary.dataStartByte}::bigint, ${summary.fileBytes}::bigint) AS result`,
      );
      const created = rows[0]?.result;
      if (!created)
        throw failure(
          'DEPENDENCY_UNAVAILABLE',
          'UPLOAD_FAILED',
          'The settlement file could not be stored.',
        );
      // The batch becomes claimable only after its object exists; a retried upload of the same
      // bytes finishes an earlier interrupted store instead of creating a second batch.
      if (!created.fileReady) {
        await this.files.put(created.fileKey, normalizedBytes);
        await this.prisma.withOrcaActor(
          createContext,
          (tx) =>
            tx.$queryRaw`SELECT orca_recon_mark_file_ready(${created.batchId}::uuid)`,
        );
      }
      return {
        batchId: created.batchId,
        duplicate: created.duplicate,
        totalRows: summary.totalRows,
      };
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      return mapDatabaseError(error);
    }
  }

  templateWorkbook(): Promise<Buffer> {
    return buildSettlementTemplateBuffer();
  }

  async list(
    context: OrcaDatabaseContext,
    limit: number,
    before: string | undefined,
  ): Promise<{
    items: SettlementBatchView[];
    pagination: { limit: number; hasNext: boolean; nextCursor: string | null };
  }> {
    const cursor = before ? new Date(before) : null;
    if (cursor && !Number.isFinite(cursor.getTime()))
      throw failure(
        'VALIDATION',
        'INVALID_CURSOR',
        'The page cursor is invalid.',
      );
    const rows = await this.prisma.withOrcaActor(
      { ...context, action: 'reconciliation.read' },
      (tx) =>
        tx.$queryRaw<
          BatchRow[]
        >`SELECT * FROM orca_recon_batches(${limit + 1}::integer, ${cursor}::timestamptz)`,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const now = new Date();
    return {
      items: page.map((row) => {
        return {
          id: row.id,
          carrierCode: row.carrier_code,
          fileName: row.file_name,
          status: row.status,
          totalRows: row.total_rows,
          processedRows: row.processed_rows,
          matchedRows: row.matched,
          exceptionRows: row.exceptions,
          collectedCodVnd: row.collected_cod_vnd,
          feeVnd: row.fee_vnd,
          remittedVnd: row.remitted_vnd,
          createdAt: row.created_at.toISOString(),
          completedAt: row.completed_at?.toISOString() ?? null,
          ...settlementSchedule(row.created_at, row.completed_at, now),
        };
      }),
      pagination: {
        limit,
        hasNext: rows.length > limit,
        nextCursor:
          rows.length > limit && last ? last.created_at.toISOString() : null,
      },
    };
  }

  async records(
    context: OrcaDatabaseContext,
    batchId: string,
    exceptionsOnly: boolean,
    afterRow: number,
    limit: number,
  ): Promise<{
    items: SettlementRecordView[];
    pagination: { limit: number; hasNext: boolean; nextCursor: string | null };
  }> {
    const rows = await this.prisma.withOrcaActor(
      { ...context, action: 'reconciliation.read' },
      (tx) =>
        tx.$queryRaw<
          RecordRow[]
        >`SELECT * FROM orca_recon_batch_records(${batchId}::uuid, ${exceptionsOnly}, ${afterRow}::integer, ${limit + 1}::integer)`,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        rowNumber: row.row_number,
        trackingNumber: row.tracking_number,
        matchStatus: row.match_status,
        discrepancies: row.discrepancies,
        expectedFeeVnd: row.expected_fee_vnd,
        actualFeeVnd: row.actual_fee_vnd,
        expectedCodVnd: row.expected_cod_vnd,
        collectedCodVnd: row.collected_cod_vnd,
        remittedCodVnd: row.remitted_cod_vnd,
      })),
      pagination: {
        limit,
        hasNext: rows.length > limit,
        nextCursor:
          rows.length > limit && last ? String(last.row_number) : null,
      },
    };
  }

  async complete(
    context: OrcaDatabaseContext,
    batchId: string,
  ): Promise<SettlementCompletion> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.update' },
        (tx) =>
          tx.$queryRaw<
            { result: SettlementCompletion }[]
          >`SELECT orca_recon_complete_batch(${batchId}::uuid) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw failure(
          'DEPENDENCY_UNAVAILABLE',
          'COMPLETE_FAILED',
          'The batch could not be completed.',
        );
      return result;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      return mapDatabaseError(error);
    }
  }

  async linkRemittance(
    context: OrcaDatabaseContext,
    batchId: string,
    evidence: {
      bankReference: string;
      amountVnd: string;
      receivedAt: string;
      evidenceRef: string;
    },
  ): Promise<{ id: string; isReplay: boolean }> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.update' },
        (tx) =>
          tx.$queryRaw<
            { result: { id: string; isReplay: boolean } }[]
          >`SELECT orca_recon_link_remittance(${batchId}::uuid,${evidence.bankReference},${evidence.amountVnd}::numeric,${new Date(evidence.receivedAt)}::timestamptz,${evidence.evidenceRef}) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw failure(
          'DEPENDENCY_UNAVAILABLE',
          'REMITTANCE_FAILED',
          'Bank evidence could not be linked.',
        );
      return result;
    } catch (error) {
      return mapDatabaseError(error);
    }
  }

  async linkSepay(
    context: OrcaDatabaseContext,
    batchId: string,
    notificationId: string,
  ): Promise<{ id: string; isReplay: boolean }> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.update' },
        (tx) =>
          tx.$queryRaw<
            { result: { id: string; isReplay: boolean } }[]
          >`SELECT orca_recon_link_sepay(${batchId}::uuid,${notificationId}::uuid) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw failure(
          'DEPENDENCY_UNAVAILABLE',
          'REMITTANCE_FAILED',
          'Bank evidence could not be linked.',
        );
      return result;
    } catch (error) {
      return mapDatabaseError(error);
    }
  }

  async remittances(
    context: OrcaDatabaseContext,
    batchId: string,
  ): Promise<
    {
      id: string;
      bankReference: string;
      amountVnd: string;
      receivedAt: string;
      evidenceRef: string;
    }[]
  > {
    const rows = await this.prisma.withOrcaActor(
      { ...context, action: 'reconciliation.read' },
      (tx) =>
        tx.$queryRaw<
          {
            id: string;
            bank_reference: string;
            amount_vnd: string;
            received_at: Date;
            evidence_ref: string;
          }[]
        >`SELECT * FROM orca_recon_remittances(${batchId}::uuid)`,
    );
    return rows.map((row) => ({
      id: row.id,
      bankReference: row.bank_reference,
      amountVnd: row.amount_vnd,
      receivedAt: row.received_at.toISOString(),
      evidenceRef: row.evidence_ref,
    }));
  }
}
