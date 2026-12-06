import 'reflect-metadata';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { SettlementFileStorage } from '@orca/shared';

import { SETTLEMENT_CSV_V1_HEADER } from '../domain/settlement-file';
import { SettlementBatchService } from './settlement-batch.service';

const context = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000005',
  action: 'reconciliation.create',
} as unknown as OrcaDatabaseContext;
const batchId = '00000000-0000-4000-8000-000000000010';
const fileKey = `reconciliation-settlements/${batchId}.csv`;
const file = Buffer.from(
  [SETTLEMENT_CSV_V1_HEADER, '1,demo,GHN-1,DELIVERED,10,0,0,10', ''].join('\n'),
);

describe('SettlementBatchService.upload', () => {
  const queryRaw = jest.fn();
  const put = jest.fn();
  let service: SettlementBatchService;

  beforeEach(() => {
    jest.resetAllMocks();
    const prisma = {
      withOrcaActor: async (
        _context: unknown,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    } as unknown as PrismaService;
    service = new SettlementBatchService(prisma, {
      put,
      getRange: jest.fn(),
    } as unknown as SettlementFileStorage);
  });

  it('creates the batch, stores the object and only then marks it ready', async () => {
    queryRaw
      .mockResolvedValueOnce([
        { result: { batchId, duplicate: false, fileReady: false, fileKey } },
      ])
      .mockResolvedValueOnce([{ orca_recon_mark_file_ready: true }]);

    await expect(
      service.upload(context, 'GHN', 'settlement.csv', file),
    ).resolves.toEqual({ batchId, duplicate: false, totalRows: 1 });

    const create = queryRaw.mock.calls[0] ?? [];
    expect(create.slice(1)).toEqual([
      'GHN',
      'settlement.csv',
      expect.stringMatching(/^[a-f0-9]{64}$/),
      1,
      SETTLEMENT_CSV_V1_HEADER.length + 1,
      file.length,
    ]);
    expect(put).toHaveBeenCalledWith(fileKey, file);
    expect(put.mock.invocationCallOrder[0]).toBeLessThan(
      queryRaw.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it('does not store the object again for a duplicate whose file is already ready', async () => {
    queryRaw.mockResolvedValueOnce([
      { result: { batchId, duplicate: true, fileReady: true, fileKey } },
    ]);

    await expect(
      service.upload(context, 'GHN', 'again.csv', file),
    ).resolves.toMatchObject({ duplicate: true });

    expect(put).not.toHaveBeenCalled();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('leaves the batch unclaimable when the object store fails', async () => {
    queryRaw.mockResolvedValueOnce([
      { result: { batchId, duplicate: false, fileReady: false, fileKey } },
    ]);
    put.mockRejectedValue(
      Object.assign(new Error('down'), {
        code: 'RECONCILIATION.FILE_STORAGE_UNAVAILABLE',
      }),
    );

    await expect(
      service.upload(context, 'GHN', 'settlement.csv', file),
    ).rejects.toThrow('down');

    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it('rejects an unsupported header before any database or storage work', async () => {
    await expect(
      service.upload(context, 'GHN', 'x.csv', Buffer.from('a,b\n1,2')),
    ).rejects.toMatchObject({
      code: 'RECONCILIATION.INVALID_SETTLEMENT_FILE',
    });

    expect(queryRaw).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('maps an unknown carrier to RECONCILIATION.CARRIER_NOT_FOUND', async () => {
    queryRaw.mockRejectedValueOnce(new Error('ERROR: CARRIER_NOT_FOUND'));

    await expect(
      service.upload(context, 'NOPE', 'x.csv', file),
    ).rejects.toMatchObject({ code: 'RECONCILIATION.CARRIER_NOT_FOUND' });
  });

  it.each([
    'REMITTANCE_NOT_VERIFIED',
    'REMITTANCE_REFERENCE_CONFLICT',
    'REMITTANCE_INVALID',
  ])('maps %s to a safe typed error', async (reason) => {
    queryRaw.mockRejectedValueOnce(new Error(`ERROR: ${reason}`));

    await expect(service.complete(context, batchId)).rejects.toMatchObject({
      code: `RECONCILIATION.${reason}`,
    });
  });

  it('links a bank receipt and replays its durable result', async () => {
    queryRaw.mockResolvedValue([{ result: { id: batchId, isReplay: true } }]);

    await expect(
      service.linkRemittance(context, batchId, {
        bankReference: 'synthetic-bank-1',
        amountVnd: '1000',
        receivedAt: '2026-11-01T00:00:00Z',
        evidenceRef: 'synthetic-bank.pdf',
      }),
    ).resolves.toEqual({ id: batchId, isReplay: true });
    expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([
      batchId,
      'synthetic-bank-1',
      '1000',
      new Date('2026-11-01T00:00:00Z'),
      'synthetic-bank.pdf',
    ]);
  });

  it('uses only the persisted notification identity when linking SePay', async () => {
    queryRaw.mockResolvedValue([{ result: { id: batchId, isReplay: false } }]);

    await expect(service.linkSepay(context, batchId, batchId)).resolves.toEqual(
      { id: batchId, isReplay: false },
    );
    expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([batchId, batchId]);
  });
});

describe('SettlementBatchService.list', () => {
  it('returns the money totals of each file as whole VND strings', async () => {
    const queryRaw = jest.fn().mockResolvedValue([
      {
        id: batchId,
        carrier_code: 'GHTK',
        file_name: 'bien-ban-ghtk.xlsx',
        status: 'READY',
        total_rows: 3,
        processed_rows: 3,
        matched: 2,
        exceptions: 1,
        created_at: new Date('2026-12-07T02:00:00.000Z'),
        completed_at: null,
        collected_cod_vnd: '1250000',
        fee_vnd: '96000',
        remitted_vnd: '1154000',
      },
    ]);
    const prisma = {
      withOrcaActor: async (
        _context: unknown,
        work: (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown>,
      ) => work({ $queryRaw: queryRaw }),
    } as unknown as PrismaService;
    const service = new SettlementBatchService(
      prisma,
      {} as unknown as SettlementFileStorage,
    );

    const page = await service.list(context, 20, undefined);

    expect(page.items[0]).toMatchObject({
      id: batchId,
      matchedRows: 2,
      exceptionRows: 1,
      collectedCodVnd: '1250000',
      feeVnd: '96000',
      remittedVnd: '1154000',
    });
  });
});
