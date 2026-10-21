import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';

import { SETTLEMENT_CSV_V1_HEADER } from '../domain/settlement-file';
import {
  SETTLEMENT_CHUNK_ROWS,
  SettlementIngestService,
} from './settlement-ingest.service';

const batchId = '00000000-0000-4000-8000-000000000010';
const shipmentId = '00000000-0000-4000-8000-000000000001';
const tenantId = '00000000-0000-4000-8000-000000000002';

function file(rows: number): Buffer {
  const lines = [SETTLEMENT_CSV_V1_HEADER];
  for (let i = 1; i <= rows; i++)
    lines.push(`1,demo,GHN-${i},DELIVERED,230000,19000,0,211000`);
  return Buffer.from(lines.join('\r\n'));
}

describe('SettlementIngestService.processNextChunk', () => {
  const queryRaw = jest.fn();
  let service: SettlementIngestService;

  beforeEach(() => {
    jest.resetAllMocks();
    const prisma = {
      withSystemJobContext: async (
        _job: string,
        _action: string,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    } as unknown as PrismaService;
    service = new SettlementIngestService(prisma, new ConfigService({}));
  });

  it('returns false without any lookup when no batch is queued', async () => {
    queryRaw.mockResolvedValueOnce([]);

    await expect(service.processNextChunk()).resolves.toBe(false);

    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('stores the next bounded chunk from the checkpoint with classified records', async () => {
    const rows = SETTLEMENT_CHUNK_ROWS + 3;
    queryRaw
      .mockResolvedValueOnce([
        {
          batch_id: batchId,
          carrier_code: 'GHN',
          checkpoint_row: SETTLEMENT_CHUNK_ROWS,
          total_rows: rows,
          content: file(rows),
        },
      ])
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

    const storeCall = queryRaw.mock.calls[2] ?? [];
    expect(storeCall[2]).toBe(SETTLEMENT_CHUNK_ROWS + 1);
    const records = JSON.parse(String(storeCall[3])) as {
      rowNumber: number;
      matchStatus: string;
    }[];
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({
      rowNumber: SETTLEMENT_CHUNK_ROWS + 1,
      matchStatus: 'AUTO_MATCHED',
    });
    expect(records[1]).toMatchObject({ matchStatus: 'NOT_FOUND' });
  });

  it('rejects an invalid tolerance before touching the database', async () => {
    service = new SettlementIngestService(
      {} as PrismaService,
      new ConfigService({ RECON_TOLERANCE_VND: '-1' }),
    );

    await expect(service.processNextChunk()).rejects.toMatchObject({
      code: 'RECONCILIATION.INVALID_TOLERANCE',
    });
  });
});
