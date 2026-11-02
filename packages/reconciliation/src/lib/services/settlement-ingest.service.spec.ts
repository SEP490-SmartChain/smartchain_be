import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';
import { SettlementFileStorage } from '@orca/shared';

import { SETTLEMENT_CSV_V1_HEADER } from '../domain/settlement-file';
import {
  SETTLEMENT_CHUNK_ROWS,
  SettlementIngestService,
} from './settlement-ingest.service';

const batchId = '00000000-0000-4000-8000-000000000010';
const shipmentId = '00000000-0000-4000-8000-000000000001';
const tenantId = '00000000-0000-4000-8000-000000000002';
const fileKey = `reconciliation-settlements/${batchId}.csv`;

function file(rows: readonly string[]): Buffer {
  return Buffer.from([SETTLEMENT_CSV_V1_HEADER, ...rows].join('\r\n'));
}
function delivered(i: number): string {
  return `1,demo,GHN-${i},DELIVERED,230000,19000,0,211000`;
}

describe('SettlementIngestService.processNextChunk', () => {
  const queryRaw = jest.fn();
  const getRange = jest.fn();
  let service: SettlementIngestService;

  function claim(
    content: Buffer,
    checkpointRow: number,
    checkpointByte: number,
    totalRows: number,
  ) {
    queryRaw.mockResolvedValueOnce([
      {
        batch_id: batchId,
        carrier_code: 'GHN',
        file_key: fileKey,
        checkpoint_row: checkpointRow,
        checkpoint_byte: BigInt(checkpointByte),
        total_rows: totalRows,
        file_bytes: BigInt(content.length),
      },
    ]);
    getRange.mockImplementation(
      async (_key: string, start: number, max: number) =>
        content.subarray(start, start + max),
    );
  }

  beforeEach(() => {
    jest.resetAllMocks();
    const prisma = {
      withSystemJobContext: async (
        _job: string,
        _action: string,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    } as unknown as PrismaService;
    service = new SettlementIngestService(prisma, new ConfigService({}), {
      put: jest.fn(),
      getRange,
    } as unknown as SettlementFileStorage);
  });

  it('returns false without reading the file when no batch is queued', async () => {
    queryRaw.mockResolvedValueOnce([]);

    await expect(service.processNextChunk()).resolves.toBe(false);

    expect(getRange).not.toHaveBeenCalled();
  });

  it('reads only a bounded range from the byte checkpoint and stores the next rows', async () => {
    const rows = Array.from({ length: SETTLEMENT_CHUNK_ROWS + 3 }, (_, i) =>
      delivered(i + 1),
    );
    const content = file(rows);
    const header = SETTLEMENT_CSV_V1_HEADER.length + 2;
    const firstChunkBytes = rows
      .slice(0, SETTLEMENT_CHUNK_ROWS)
      .reduce((sum, row) => sum + row.length + 2, 0);
    claim(
      content,
      SETTLEMENT_CHUNK_ROWS,
      header + firstChunkBytes,
      rows.length,
    );
    queryRaw
      .mockResolvedValueOnce([
        {
          tracking_number: `GHN-${SETTLEMENT_CHUNK_ROWS + 1}`,
          shipment_id: shipmentId,
          tenant_id: tenantId,
          expected_cod_vnd: '230000',
          expected_purchase_fee_vnd: '19000',
          chargeable_weight_g: 500,
          matches: 1,
        },
      ])
      .mockResolvedValueOnce([]);

    await expect(service.processNextChunk()).resolves.toBe(true);

    expect(getRange).toHaveBeenCalledWith(
      fileKey,
      header + firstChunkBytes,
      expect.any(Number),
    );
    const store = queryRaw.mock.calls[2] ?? [];
    expect(store[2]).toBe(SETTLEMENT_CHUNK_ROWS + 1);
    expect(store[3]).toBe(header + firstChunkBytes);
    expect(store[4]).toBe(content.length);
    const records = JSON.parse(String(store[5])) as {
      rowNumber: number;
      matchStatus: string;
    }[];
    expect(records.map((r) => r.matchStatus)).toEqual([
      'AUTO_MATCHED',
      'NOT_FOUND',
      'NOT_FOUND',
    ]);
  });

  it('stores malformed rows as INVALID evidence and still advances', async () => {
    const content = file(['1,demo,GHN-1,LOST,0,0,0,0', delivered(2)]);
    claim(content, 0, SETTLEMENT_CSV_V1_HEADER.length + 2, 2);
    queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    await expect(service.processNextChunk()).resolves.toBe(true);

    const store = queryRaw.mock.calls[2] ?? [];
    const records = JSON.parse(String(store[5])) as {
      matchStatus: string;
      discrepancies: string[];
    }[];
    expect(records[0]).toMatchObject({
      matchStatus: 'INVALID',
      discrepancies: ['INVALID_ROW:STATUS'],
    });
    expect(store[4]).toBe(content.length);
  });

  it('rejects with RECONCILIATION.UNREADABLE_SETTLEMENT_RANGE when no complete row fits the range', async () => {
    const content = Buffer.concat([
      Buffer.from(`${SETTLEMENT_CSV_V1_HEADER}\r\n`),
      Buffer.alloc(2 * 1024 * 1024, 0x61),
      Buffer.from('\n'),
    ]);
    claim(content, 0, SETTLEMENT_CSV_V1_HEADER.length + 2, 1);

    await expect(service.processNextChunk()).rejects.toMatchObject({
      code: 'RECONCILIATION.UNREADABLE_SETTLEMENT_RANGE',
    });
  });

  it('rejects an invalid tolerance before touching the database', async () => {
    service = new SettlementIngestService(
      {} as PrismaService,
      new ConfigService({ RECON_TOLERANCE_VND: '-1' }),
      {} as SettlementFileStorage,
    );

    await expect(service.processNextChunk()).rejects.toMatchObject({
      code: 'RECONCILIATION.INVALID_TOLERANCE',
    });
  });
});
