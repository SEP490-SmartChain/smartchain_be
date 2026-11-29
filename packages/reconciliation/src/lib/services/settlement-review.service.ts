import type { Writable } from 'node:stream';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { stream as excelStream } from 'exceljs';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { isSettlementRow } from '../domain/settlement-file';
import { buildSettlementRecord } from '../domain/settlement-record';
import { spreadsheetSafeText } from '../domain/spreadsheet-safe-text';

export const DISPUTE_STATUSES = [
  'OPEN',
  'SUBMITTED',
  'ACKNOWLEDGED',
  'RESOLVED',
  'REJECTED',
] as const;
export type DisputeStatus = (typeof DISPUTE_STATUSES)[number];

const EXPORT_PAGE_ROWS = 2000;
const DEFAULT_TOLERANCE_VND = '500';

export interface ManualMatchResult {
  readonly rowNumber: number;
  readonly shipmentId: string;
  readonly matchStatus: 'MANUALLY_MATCHED';
  readonly discrepancies: readonly string[];
}

export interface DisputeView {
  readonly id: string;
  readonly code: string;
  readonly carrierCode: string;
  readonly batchId: string;
  readonly status: DisputeStatus;
  readonly claimedAmountVnd: string;
  readonly resolvedAmountVnd: string | null;
  readonly externalTicketRef: string | null;
  readonly records: number;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DisputeDetail extends DisputeView {
  readonly items: readonly {
    readonly rowNumber: number;
    readonly trackingNumber: string;
    readonly matchStatus: string;
    readonly discrepancies: readonly string[];
    readonly claimedAmountVnd: string;
    readonly resolvedCodVnd?: string | null;
  }[];
  readonly events: readonly {
    readonly kind: string;
    readonly fromStatus: string | null;
    readonly toStatus: string | null;
    readonly note: string | null;
    readonly createdAt: string;
  }[];
}

export interface DisputeChange {
  readonly codResolutions?: readonly {
    readonly rowNumber: number;
    readonly amountVnd: string;
  }[];
  readonly expectedVersion: number;
  readonly status?: DisputeStatus;
  readonly externalTicketRef?: string;
  readonly resolvedAmountVnd?: string;
  readonly note?: string;
}

interface CandidateRow {
  readonly raw: unknown;
  readonly match_status: string;
  readonly shipment_id: string | null;
  readonly tenant_id: string | null;
  readonly expected_cod_vnd: string;
  readonly expected_purchase_fee_vnd: string;
  readonly chargeable_weight_g: number;
  readonly matches: number;
}

interface ExportRow {
  readonly row_number: number;
  readonly tracking_number: string;
  readonly match_status: string;
  readonly discrepancies: string[];
  readonly expected_fee_vnd: string;
  readonly actual_fee_vnd: string;
  readonly fee_difference_vnd: string;
  readonly expected_cod_vnd: string;
  readonly collected_cod_vnd: string | null;
  readonly remitted_cod_vnd: string | null;
  readonly cod_difference_vnd: string | null;
  readonly withheld_freight_vnd: string | null;
}

interface DisputeRow {
  readonly id: string;
  readonly code: string;
  readonly carrier_code: string;
  readonly batch_id: string;
  readonly status: DisputeStatus;
  readonly claimed_amount_vnd: string;
  readonly resolved_amount_vnd: string | null;
  readonly external_ticket_ref: string | null;
  readonly records: number;
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

const DATABASE_ERRORS: ReadonlyArray<
  readonly [
    string,
    ConstructorParameters<typeof ApplicationError>[0]['category'],
    string,
  ]
> = [
  [
    'REMITTANCE_NOT_VERIFIED',
    'BUSINESS_RULE',
    'Link sufficient verified bank remittance before resolving COD.',
  ],
  [
    'DISPUTE_COD_ALLOCATION_REQUIRED',
    'VALIDATION',
    'Supply an agreed gross COD amount for each disputed COD row.',
  ],
  ['BATCH_NOT_FOUND', 'NOT_FOUND', 'The batch is unavailable.'],
  [
    'BATCH_ALREADY_COMPLETED',
    'CONFLICT',
    'The batch has already been completed and locked.',
  ],
  ['RECORD_NOT_FOUND', 'NOT_FOUND', 'The settlement row is unavailable.'],
  [
    'RECORD_NOT_MATCHABLE',
    'BUSINESS_RULE',
    'Only unmatched or ambiguous rows can be matched manually.',
  ],
  [
    'SHIPMENT_NOT_FOUND',
    'NOT_FOUND',
    'No shipment of this carrier has that tracking number.',
  ],
  [
    'SHIPMENT_ALREADY_IN_BATCH',
    'CONFLICT',
    'This shipment is already matched to another row of the batch.',
  ],
  [
    'RECORD_NOT_DISPUTABLE',
    'BUSINESS_RULE',
    'Only rows with a freight/COD discrepancy or an unknown waybill can be disputed.',
  ],
  [
    'RECORD_ALREADY_DISPUTED',
    'CONFLICT',
    'A selected row already belongs to a dispute.',
  ],
  ['DISPUTE_NOT_FOUND', 'NOT_FOUND', 'The dispute is unavailable.'],
  [
    'DISPUTE_STALE',
    'CONFLICT',
    'The dispute changed meanwhile. Reload it and try again.',
  ],
  [
    'DISPUTE_INVALID_TRANSITION',
    'BUSINESS_RULE',
    'The dispute cannot move to that status from its current status.',
  ],
  [
    'DISPUTE_RESOLUTION_REQUIRED',
    'VALIDATION',
    'Enter the amount agreed with the carrier to resolve the dispute.',
  ],
  [
    'DISPUTE_SUBMISSION_EVIDENCE_REQUIRED',
    'VALIDATION',
    'Enter the carrier ticket reference or a note describing the manual submission.',
  ],
];

function failure(
  category: ConstructorParameters<typeof ApplicationError>[0]['category'],
  reason: string,
  message: string,
  cause?: unknown,
): ApplicationError {
  return new ApplicationError({
    category,
    code: `RECONCILIATION.${reason}`,
    message,
    cause,
  });
}

/** Translates refusals raised by the SQL functions into stable domain errors. */
function mapDatabaseError(error: unknown): never {
  if (error instanceof ApplicationError) throw error;
  const message = error instanceof Error ? error.message : '';
  const known = DATABASE_ERRORS.find(([reason]) => message.includes(reason));
  if (known) throw failure(known[1], known[0], known[2], error);
  throw error;
}

function toView(row: DisputeRow): DisputeView {
  return {
    id: row.id,
    code: row.code,
    carrierCode: row.carrier_code,
    batchId: row.batch_id,
    status: row.status,
    claimedAmountVnd: row.claimed_amount_vnd,
    resolvedAmountVnd: row.resolved_amount_vnd,
    externalTicketRef: row.external_ticket_ref,
    records: row.records,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const EXPORT_STATUS_LABELS: Record<string, string> = {
  AUTO_MATCHED: 'Khớp tự động',
  MANUALLY_MATCHED: 'Khớp thủ công',
  NOT_FOUND: 'Không tìm thấy vận đơn',
  AMBIGUOUS: 'Trùng mã vận đơn',
  RETURN: 'Đơn hoàn',
  INVALID: 'Dòng lỗi dữ liệu',
};

const EXPORT_DISCREPANCY_LABELS: Record<string, string> = {
  NOT_FOUND: 'Không tìm thấy vận đơn',
  AMBIGUOUS: 'Nhiều vận đơn trùng mã',
  FREIGHT_MISMATCH: 'Lệch cước vận chuyển',
  COD_MISMATCH: 'Lệch tiền COD',
  COLLECTION_REMITTANCE_MISMATCH: 'Lệch COD thu hộ và chuyển về',
  RETURN: 'Đơn hoàn hàng',
  INVALID: 'Dòng dữ liệu không hợp lệ',
};

function exportStatusLabel(status: string): string {
  return EXPORT_STATUS_LABELS[status] ?? status;
}

function exportDiscrepancyLabels(items: readonly string[]): string {
  return items
    .map((item) => EXPORT_DISCREPANCY_LABELS[item] ?? item)
    .join(', ');
}

function exportAmount(value: string | null): number | string {
  if (value === null || value === '') return '';
  const amount = BigInt(value);
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) &&
    amount >= BigInt(Number.MIN_SAFE_INTEGER)
    ? Number(amount)
    : value;
}

/**
 * UC-140–143 for the ORCA Accountant after the worker processed a batch. Every SQL function
 * re-checks the Accountant role; this service validates input, reuses the worker's pure
 * classification for manual matches and maps results.
 */
@Injectable()
export class SettlementReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private tolerance(): string {
    const value =
      this.config.get<string>('RECON_TOLERANCE_VND') ?? DEFAULT_TOLERANCE_VND;
    if (!/^(0|[1-9]\d{0,9})$/.test(value))
      throw failure(
        'VALIDATION',
        'INVALID_TOLERANCE',
        'RECON_TOLERANCE_VND must be a non-negative integer.',
      );
    return value;
  }

  async manualMatch(
    context: OrcaDatabaseContext,
    batchId: string,
    rowNumber: number,
    trackingNumber: string,
    reason: string,
  ): Promise<ManualMatchResult> {
    const tolerance = this.tolerance();
    try {
      return await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.update' },
        async (tx) => {
          const candidates = await tx.$queryRaw<
            CandidateRow[]
          >`SELECT * FROM orca_recon_manual_candidate(${batchId}::uuid, ${rowNumber}::integer, ${trackingNumber})`;
          const candidate = candidates[0];
          if (!candidate)
            throw failure(
              'NOT_FOUND',
              'RECORD_NOT_FOUND',
              'The settlement row is unavailable.',
            );
          if (!['NOT_FOUND', 'AMBIGUOUS'].includes(candidate.match_status))
            throw failure(
              'BUSINESS_RULE',
              'RECORD_NOT_MATCHABLE',
              'Only unmatched or ambiguous rows can be matched manually.',
            );
          if (candidate.matches !== 1 || !candidate.shipment_id)
            throw failure(
              'NOT_FOUND',
              'SHIPMENT_NOT_FOUND',
              'No single shipment of this carrier has that tracking number.',
            );
          if (!isSettlementRow(candidate.raw))
            throw failure(
              'BUSINESS_RULE',
              'RECORD_NOT_MATCHABLE',
              'The stored settlement row cannot be reclassified.',
            );
          const record = buildSettlementRecord(
            candidate.raw,
            {
              shipmentId: candidate.shipment_id,
              tenantId: candidate.tenant_id,
              expectedCodVnd: candidate.expected_cod_vnd,
              expectedPurchaseFeeVnd: candidate.expected_purchase_fee_vnd,
              chargeableWeightG: candidate.chargeable_weight_g,
              matches: 1,
            },
            tolerance,
          );
          const applied = await tx.$queryRaw<
            { result: ManualMatchResult }[]
          >`SELECT orca_recon_apply_manual_match(${batchId}::uuid, ${rowNumber}::integer, ${candidate.shipment_id}::uuid, ${JSON.stringify(record)}::jsonb, ${reason}) AS result`;
          const result = applied[0]?.result;
          if (!result)
            throw failure(
              'DEPENDENCY_UNAVAILABLE',
              'MATCH_FAILED',
              'The manual match could not be saved.',
            );
          return result;
        },
      );
    } catch (error) {
      return mapDatabaseError(error);
    }
  }

  async codAging(
    context: OrcaDatabaseContext,
    limit: number,
    after?: string,
  ): Promise<{
    items: {
      carrierCode: string;
      tenantId: string;
      shipmentCount: number;
      codVnd: string;
      oldestDeliveredAt: string;
    }[];
    pagination: { limit: number; hasNext: boolean; nextCursor: string | null };
  }> {
    const days = Number(this.config.get<string>('COD_AGING_DAYS') ?? '7');
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw failure(
        'VALIDATION',
        'INVALID_AGING_DAYS',
        'COD_AGING_DAYS must be between 1 and 365.',
      );
    const rows = await this.prisma.withOrcaActor(
      { ...context, action: 'reconciliation.read' },
      (tx) =>
        tx.$queryRaw<
          {
            carrier_code: string;
            tenant_id: string;
            shipment_count: number;
            cod_vnd: string;
            oldest_delivered_at: Date;
            cursor: string;
          }[]
        >`SELECT * FROM orca_recon_cod_aging(${days}::integer,${limit + 1}::integer,${after ?? null})`,
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map((row) => ({
        carrierCode: row.carrier_code,
        tenantId: row.tenant_id,
        shipmentCount: row.shipment_count,
        codVnd: row.cod_vnd,
        oldestDeliveredAt: row.oldest_delivered_at.toISOString(),
      })),
      pagination: {
        limit,
        hasNext: rows.length > limit,
        nextCursor: rows.length > limit ? (page.at(-1)?.cursor ?? null) : null,
      },
    };
  }

  /**
   * UC-142: streams an Excel workbook page by page; the whole batch is never held in memory.
   * Text cells are neutralized against spreadsheet formula injection.
   */
  async exportWorkbook(
    context: OrcaDatabaseContext,
    batchId: string,
    exceptionsOnly: boolean,
    openOutput: () => Writable,
  ): Promise<void> {
    const readPage = async (afterRow: number): Promise<ExportRow[]> => {
      try {
        return await this.prisma.withOrcaActor(
          { ...context, action: 'reconciliation.read' },
          (tx) =>
            tx.$queryRaw<
              ExportRow[]
            >`SELECT * FROM orca_recon_export_records(${batchId}::uuid, ${exceptionsOnly}, ${afterRow}::integer, ${EXPORT_PAGE_ROWS}::integer)`,
        );
      } catch (error) {
        return mapDatabaseError(error);
      }
    };
    // Authorization and existence are checked before the first byte is written.
    let page = await readPage(0);
    const workbook = new excelStream.xlsx.WorkbookWriter({
      stream: openOutput(),
      useStyles: false,
      useSharedStrings: false,
    });
    const sheet = workbook.addWorksheet('Đối soát');
    sheet.columns = [
      { header: 'Dòng', key: 'row', width: 8 },
      { header: 'Mã vận đơn', key: 'tracking', width: 22 },
      { header: 'Trạng thái khớp', key: 'status', width: 20 },
      { header: 'Lý do lệch', key: 'discrepancies', width: 30 },
      { header: 'Cước dự kiến (VND)', key: 'expectedFee', width: 22 },
      { header: 'Cước hãng thu (VND)', key: 'actualFee', width: 22 },
      { header: 'Chênh lệch cước (VND)', key: 'feeDifference', width: 24 },
      { header: 'COD dự kiến (VND)', key: 'expectedCod', width: 22 },
      { header: 'COD hãng thu (VND)', key: 'collectedCod', width: 22 },
      { header: 'COD hãng chuyển về (VND)', key: 'remittedCod', width: 26 },
      { header: 'Chênh lệch COD (VND)', key: 'codDifference', width: 22 },
      { header: 'Cước hãng trừ vào COD (VND)', key: 'withheld', width: 28 },
    ];
    while (page.length > 0) {
      for (const row of page)
        sheet
          .addRow({
            row: row.row_number,
            tracking: spreadsheetSafeText(row.tracking_number),
            status: exportStatusLabel(row.match_status),
            discrepancies: spreadsheetSafeText(
              exportDiscrepancyLabels(row.discrepancies),
            ),
            expectedFee: exportAmount(row.expected_fee_vnd),
            actualFee: exportAmount(row.actual_fee_vnd),
            feeDifference: exportAmount(row.fee_difference_vnd),
            expectedCod: exportAmount(row.expected_cod_vnd),
            collectedCod: exportAmount(row.collected_cod_vnd),
            remittedCod: exportAmount(row.remitted_cod_vnd),
            codDifference: exportAmount(row.cod_difference_vnd),
            withheld: exportAmount(row.withheld_freight_vnd),
          })
          .commit();
      const last = page[page.length - 1];
      page =
        last && page.length === EXPORT_PAGE_ROWS
          ? await readPage(last.row_number)
          : [];
    }
    sheet.commit();
    await workbook.commit();
  }

  async openDispute(
    context: OrcaDatabaseContext,
    batchId: string,
    rowNumbers: readonly number[],
    externalTicketRef: string | undefined,
    note: string | undefined,
  ): Promise<{
    id: string;
    code: string;
    claimedAmountVnd: string;
    records: number;
  }> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.update' },
        (tx) =>
          tx.$queryRaw<
            {
              result: {
                id: string;
                code: string;
                claimedAmountVnd: string;
                records: number;
              };
            }[]
          >`SELECT orca_recon_open_dispute(${batchId}::uuid, ${[...rowNumbers]}::integer[], ${externalTicketRef ?? null}, ${note ?? null}) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw failure(
          'DEPENDENCY_UNAVAILABLE',
          'DISPUTE_FAILED',
          'The dispute could not be opened.',
        );
      return result;
    } catch (error) {
      return mapDatabaseError(error);
    }
  }

  async updateDispute(
    context: OrcaDatabaseContext,
    disputeId: string,
    change: DisputeChange,
  ): Promise<{ id: string; status: DisputeStatus; version: number }> {
    if (change.status === undefined && change.note === undefined)
      throw failure(
        'VALIDATION',
        'DISPUTE_CHANGE_REQUIRED',
        'Choose a new status or add a note.',
      );
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.update' },
        (tx) =>
          tx.$queryRaw<
            { result: { id: string; status: DisputeStatus; version: number } }[]
          >`SELECT orca_recon_update_dispute(${disputeId}::uuid, ${change.expectedVersion}::integer, ${change.status ?? null}, ${change.externalTicketRef ?? null}, ${change.resolvedAmountVnd ?? null}::numeric, ${change.note ?? null}, ${change.codResolutions ? JSON.stringify(change.codResolutions) : null}::jsonb) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw failure(
          'DEPENDENCY_UNAVAILABLE',
          'DISPUTE_FAILED',
          'The dispute could not be updated.',
        );
      return result;
    } catch (error) {
      return mapDatabaseError(error);
    }
  }

  async listDisputes(
    context: OrcaDatabaseContext,
    filter: { status?: DisputeStatus; batchId?: string },
    limit: number,
    before: string | undefined,
  ): Promise<{
    items: DisputeView[];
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
          DisputeRow[]
        >`SELECT * FROM orca_recon_disputes(${filter.status ?? null}, ${filter.batchId ?? null}::uuid, ${limit + 1}::integer, ${cursor}::timestamptz)`,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toView),
      pagination: {
        limit,
        hasNext: rows.length > limit,
        nextCursor:
          rows.length > limit && last ? last.created_at.toISOString() : null,
      },
    };
  }

  async disputeDetail(
    context: OrcaDatabaseContext,
    disputeId: string,
  ): Promise<DisputeDetail> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'reconciliation.read' },
        (tx) =>
          tx.$queryRaw<
            { result: Omit<DisputeDetail, 'records'> }[]
          >`SELECT orca_recon_dispute_detail(${disputeId}::uuid) AS result`,
      );
      const detail = rows[0]?.result;
      if (!detail)
        throw failure(
          'NOT_FOUND',
          'DISPUTE_NOT_FOUND',
          'The dispute is unavailable.',
        );
      return { ...detail, records: detail.items.length };
    } catch (error) {
      return mapDatabaseError(error);
    }
  }
}
