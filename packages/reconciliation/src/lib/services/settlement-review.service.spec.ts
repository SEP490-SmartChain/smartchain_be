import 'reflect-metadata';
import { PassThrough, Readable } from 'node:stream';

import { ConfigService } from '@nestjs/config';
import { Workbook } from 'exceljs';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import { spreadsheetSafeText } from '../domain/spreadsheet-safe-text';
import { SettlementReviewService } from './settlement-review.service';

const context = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000005',
  action: 'reconciliation.update',
} as unknown as OrcaDatabaseContext;
const batchId = '00000000-0000-4000-8000-000000000010';
const shipmentId = '00000000-0000-4000-8000-000000000020';
const tenantId = '00000000-0000-4000-8000-000000000030';

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    raw: {
      rowNumber: 7,
      waybill: 'TYPO-1',
      status: 'DELIVERED',
      codCollectedVnd: '230000',
      shippingFeeVnd: '19000',
      returnFeeVnd: '0',
      netVnd: '211000',
    },
    match_status: 'NOT_FOUND',
    shipment_id: shipmentId,
    tenant_id: tenantId,
    expected_cod_vnd: '230000',
    expected_purchase_fee_vnd: '19000',
    chargeable_weight_g: 500,
    matches: 1,
    ...overrides,
  };
}

function exportRow(rowNumber: number, tracking = `T-${rowNumber}`) {
  return {
    row_number: rowNumber,
    tracking_number: tracking,
    match_status: 'AUTO_MATCHED',
    discrepancies: ['OVERCHARGED'],
    expected_fee_vnd: '19000',
    actual_fee_vnd: '25000',
    fee_difference_vnd: '6000',
    expected_cod_vnd: '230000',
    collected_cod_vnd: '230000',
    remitted_cod_vnd: '205000',
    cod_difference_vnd: '0',
    withheld_freight_vnd: '25000',
  };
}

describe('SettlementReviewService', () => {
  const queryRaw = jest.fn();
  let service: SettlementReviewService;

  beforeEach(() => {
    jest.resetAllMocks();
    const prisma = {
      withOrcaActor: async (
        _context: unknown,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    } as unknown as PrismaService;
    service = new SettlementReviewService(prisma, {
      get: () => undefined,
    } as unknown as ConfigService);
  });

  describe('manualMatch', () => {
    it('reclassifies the stored row against the chosen shipment and saves it once', async () => {
      queryRaw.mockResolvedValueOnce([candidate()]).mockResolvedValueOnce([
        {
          result: {
            rowNumber: 7,
            shipmentId,
            matchStatus: 'MANUALLY_MATCHED',
            discrepancies: [],
          },
        },
      ]);

      await expect(
        service.manualMatch(
          context,
          batchId,
          7,
          'GHN-REAL-1',
          'Typo in carrier file',
        ),
      ).resolves.toMatchObject({ matchStatus: 'MANUALLY_MATCHED', shipmentId });

      const applied = queryRaw.mock.calls[1] ?? [];
      const record = JSON.parse(String(applied[4])) as Record<string, unknown>;
      expect(record).toMatchObject({
        rowNumber: 7,
        shipmentId,
        tenantId,
        matchStatus: 'AUTO_MATCHED',
        expectedFeeVnd: '19000',
        feeDifferenceVnd: '0',
        discrepancies: [],
      });
      expect(applied[5]).toBe('Typo in carrier file');
    });

    it('rejects with RECONCILIATION.SHIPMENT_NOT_FOUND when the tracking number is ambiguous', async () => {
      queryRaw.mockResolvedValueOnce([candidate({ matches: 2 })]);

      await expect(
        service.manualMatch(context, batchId, 7, 'DUP', 'Pick one'),
      ).rejects.toMatchObject({ code: 'RECONCILIATION.SHIPMENT_NOT_FOUND' });

      expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it('rejects with RECONCILIATION.RECORD_NOT_MATCHABLE for an already matched row', async () => {
      queryRaw.mockResolvedValueOnce([
        candidate({ match_status: 'AUTO_MATCHED' }),
      ]);

      await expect(
        service.manualMatch(context, batchId, 7, 'GHN-REAL-1', 'Retry'),
      ).rejects.toMatchObject({ code: 'RECONCILIATION.RECORD_NOT_MATCHABLE' });

      expect(queryRaw).toHaveBeenCalledTimes(1);
    });

    it('rejects with RECONCILIATION.RECORD_NOT_MATCHABLE when stored evidence fails arithmetic', async () => {
      const tampered = candidate();
      queryRaw.mockResolvedValueOnce([
        { ...tampered, raw: { ...tampered.raw, netVnd: '999' } },
      ]);

      await expect(
        service.manualMatch(context, batchId, 7, 'GHN-REAL-1', 'Retry'),
      ).rejects.toMatchObject({ code: 'RECONCILIATION.RECORD_NOT_MATCHABLE' });
    });

    it('maps a database refusal to RECONCILIATION.SHIPMENT_ALREADY_IN_BATCH', async () => {
      queryRaw
        .mockResolvedValueOnce([candidate()])
        .mockRejectedValueOnce(new Error('ERROR: SHIPMENT_ALREADY_IN_BATCH'));

      await expect(
        service.manualMatch(context, batchId, 7, 'GHN-REAL-1', 'Second row'),
      ).rejects.toMatchObject({
        code: 'RECONCILIATION.SHIPMENT_ALREADY_IN_BATCH',
        category: 'CONFLICT',
      });
    });
  });

  it('reports overdue COD with exact money and a bounded group cursor', async () => {
    const row = {
      carrier_code: 'GHN',
      tenant_id: tenantId,
      shipment_count: 2,
      cod_vnd: '9007199254740993',
      oldest_delivered_at: new Date('2026-11-01T00:00:00Z'),
      cursor: `GHN:${tenantId}`,
    };
    queryRaw.mockResolvedValue([row, { ...row, carrier_code: 'GHTK' }]);

    const result = await service.codAging(context, 1);

    expect(result.items[0]?.codVnd).toBe('9007199254740993');
    expect(result.pagination).toEqual({
      limit: 1,
      hasNext: true,
      nextCursor: row.cursor,
    });
    expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([7, 2, null]);
  });

  describe('exportWorkbook', () => {
    it('streams every page into one workbook with exact amounts and neutralized text', async () => {
      const first = Array.from({ length: 2000 }, (_, i) => exportRow(i + 1));
      queryRaw
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce([exportRow(2001, '=HYPERLINK("x")')]);
      const output = new PassThrough();
      const chunks: Buffer[] = [];
      output.on('data', (chunk: Buffer) => chunks.push(chunk));

      await service.exportWorkbook(context, batchId, true, 'vi', () => output);
      if (!output.readableEnded)
        await new Promise((resolve) => output.on('end', resolve));

      const workbook = new Workbook();
      await workbook.xlsx.read(Readable.from([Buffer.concat(chunks)]));
      const sheet = workbook.getWorksheet('Đối soát');
      expect(sheet?.rowCount).toBe(2002);
      expect(sheet?.getRow(2).getCell(7).value).toBe(6000);
      expect(sheet?.getRow(2002).getCell(2).value).toBe('\'=HYPERLINK("x")');
      expect(queryRaw.mock.calls[1]?.slice(1)).toEqual([
        batchId,
        true,
        2000,
        2000,
      ]);
    });

    it.each([
      {
        language: 'vi' as const,
        sheetName: 'Đối soát',
        tracking: 'Mã vận đơn',
        status: 'Khớp tự động',
        discrepancy: 'Lệch tiền COD, UNKNOWN_CODE',
      },
      {
        language: 'en' as const,
        sheetName: 'Reconciliation',
        tracking: 'Tracking number',
        status: 'Matched automatically',
        discrepancy: 'COD mismatch, UNKNOWN_CODE',
      },
    ])('writes the workbook wording in $language', async (expected) => {
      queryRaw.mockResolvedValueOnce([
        {
          ...exportRow(1),
          match_status: 'AUTO_MATCHED',
          discrepancies: ['COD_MISMATCH', 'UNKNOWN_CODE'],
        },
      ]);
      const output = new PassThrough();
      const chunks: Buffer[] = [];
      output.on('data', (chunk: Buffer) => chunks.push(chunk));

      await service.exportWorkbook(
        context,
        batchId,
        false,
        expected.language,
        () => output,
      );
      if (!output.readableEnded)
        await new Promise((resolve) => output.on('end', resolve));

      const workbook = new Workbook();
      await workbook.xlsx.read(Readable.from([Buffer.concat(chunks)]));
      const sheet = workbook.getWorksheet(expected.sheetName);
      expect(sheet?.getRow(1).getCell(2).value).toBe(expected.tracking);
      expect(sheet?.getRow(2).getCell(3).value).toBe(expected.status);
      expect(sheet?.getRow(2).getCell(4).value).toBe(expected.discrepancy);
      expect(sheet?.getRow(2).getCell(7).value).toBe(6000);
    });

    it('does not open the download when the batch is not readable', async () => {
      queryRaw.mockRejectedValueOnce(new Error('ERROR: BATCH_NOT_FOUND'));
      const open = jest.fn();

      await expect(
        service.exportWorkbook(context, batchId, false, 'vi', open),
      ).rejects.toMatchObject({ code: 'RECONCILIATION.BATCH_NOT_FOUND' });

      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('updateDispute', () => {
    it('rejects with RECONCILIATION.DISPUTE_CHANGE_REQUIRED without a status or note', async () => {
      await expect(
        service.updateDispute(context, batchId, { expectedVersion: 1 }),
      ).rejects.toMatchObject({
        code: 'RECONCILIATION.DISPUTE_CHANGE_REQUIRED',
      });

      expect(queryRaw).not.toHaveBeenCalled();
    });

    it('maps a stale version to RECONCILIATION.DISPUTE_STALE', async () => {
      queryRaw.mockRejectedValueOnce(new Error('ERROR: DISPUTE_STALE'));

      await expect(
        service.updateDispute(context, batchId, {
          expectedVersion: 1,
          status: 'SUBMITTED',
          externalTicketRef: 'GHN-T-1',
        }),
      ).rejects.toMatchObject({
        code: 'RECONCILIATION.DISPUTE_STALE',
        category: 'CONFLICT',
      });
    });
  });
});

describe('spreadsheetSafeText', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\tx'])(
    'prefixes an apostrophe when text starts with a formula trigger (%s)',
    (value) => {
      expect(spreadsheetSafeText(value)).toBe(`'${value}`);
    },
  );

  it('returns plain text unchanged', () => {
    expect(spreadsheetSafeText('GHN-123')).toBe('GHN-123');
  });
});
