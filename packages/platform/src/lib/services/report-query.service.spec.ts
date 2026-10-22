import { Test } from '@nestjs/testing';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ReportClock } from '../domain/report-range';
import { ReportQueryService } from './report-query.service';
import { auditChanges } from './report-log.service';

describe('Scoped reporting invariants', () => {
  const context: OrcaDatabaseContext = {
    actorScope: 'TENANT',
    sellerUserId: '00000000-0000-4000-8000-000000000001',
    tenantId: '00000000-0000-4000-8000-000000000002',
    action: 'report_seller.read',
  };
  const raw = jest.fn(),
    warehouses = jest.fn();
  const db = {
    withOrcaActor: jest.fn(
      async (
        _context: OrcaDatabaseContext,
        operation: (tx: unknown) => Promise<unknown>,
      ) => operation({ $queryRaw: raw, warehouse: { findMany: warehouses } }),
    ),
  };
  let service: ReportQueryService;
  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        ReportQueryService,
        { provide: PrismaService, useValue: db },
        {
          provide: ReportClock,
          useValue: { now: () => new Date('2026-10-22T00:00:00Z') },
        },
      ],
    }).compile();
    service = module.get(ReportQueryService);
  });
  it('denies a revoked role before querying any metric', async () => {
    raw.mockResolvedValueOnce([{ allowed: false, owner: false }]);
    await expect(service.view('seller', context, {})).rejects.toMatchObject({
      code: 'PLATFORM.REPORT_SCOPE_DENIED',
    });
    expect(raw).toHaveBeenCalledTimes(1);
  });
  it('rejects a mismatched report action and mismatched warehouse before SQL', async () => {
    await expect(service.view('finance', context, {})).rejects.toMatchObject({
      category: 'AUTHORIZATION',
    });
    await expect(
      service.view('seller', context, {
        warehouseId: '00000000-0000-4000-8000-000000000003',
      }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(raw).not.toHaveBeenCalled();
  });
  it('excludes every financial section from the Staff result and SQL path', async () => {
    raw
      .mockResolvedValueOnce([{ allowed: true, owner: false }])
      .mockResolvedValueOnce([{ key: 'DELIVERED', value: '1' }])
      .mockResolvedValueOnce([{ key: '2026-10-22', value: '1' }])
      .mockResolvedValueOnce([
        {
          on_hand: '2',
          reserved: '1',
          physical_free: '1',
          quarantined: '0',
          near_expiry: '0',
          expired: '0',
          unmapped: '0',
        },
      ]);
    const result = await service.view('seller', context, {});
    expect(result.sections.map((row) => row.id)).toEqual(['orders', 'stock']);
    expect(raw).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(result)).not.toContain('VND');
    expect(result.sections[0]?.series).toHaveLength(30);
    expect(result.sections[0]?.series?.[0]).toEqual({
      key: '2026-09-23',
      value: '0',
    });
    expect(result.sections[0]?.series?.at(-1)).toEqual({
      key: '2026-10-22',
      value: '1',
    });
  });
  it('preserves exact large VND values and never adds invoice/ledger mirrors', async () => {
    raw
      .mockResolvedValueOnce([{ allowed: true, owner: true }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          on_hand: '0',
          reserved: '0',
          physical_free: '0',
          quarantined: '0',
          near_expiry: '0',
          expired: '0',
          unmapped: '0',
        },
      ])
      .mockResolvedValueOnce([
        { key: 'STORAGE', value: '9007199254740993' },
        { key: 'EXTRA_ORDER', value: '8000' },
      ]);
    const result = await service.view('seller', context, {});
    expect(
      result.sections.find((row) => row.id === 'fees')?.metrics[0]?.value,
    ).toBe('9007199254748993');
  });
  it('only exposes allowlisted masked changes from arbitrary audit snapshots', () => {
    const result = auditChanges(
      {
        password: 'do-not-expose',
        recipientPhone: '+84912345678',
        status: 'OLD',
      },
      {
        status: 'NEW',
        reason: 'Contact seller@example.test; token=private-token',
        encryptedCredentials: { secret: 'do-not-expose' },
      },
    );
    expect(result).toEqual([
      { field: 'status', before: 'OLD', after: 'NEW' },
      {
        field: 'reason',
        before: null,
        after: 'Contact [redacted]; [redacted]',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /do-not-expose|private-token|seller@example/,
    );
    expect(
      auditChanges(
        {},
        {
          roleCodes: [
            ...Array<string>(100).fill('SELLER_OWNER'),
            'private-token',
          ],
        },
      ),
    ).toEqual([{ field: 'roleCodes', before: null, after: '[redacted]' }]);
  });
  it('requires warehouse scope per view for a combined Admin/Manager without restricting Admin audit', async () => {
    raw.mockResolvedValueOnce([
      {
        allowed: true,
        admin: true,
        manager: true,
        ops: false,
        accountant: false,
        owner: false,
      },
    ]);
    warehouses.mockResolvedValueOnce([]);
    const options = await service.options({
      actorScope: 'PLATFORM',
      platformUserId: '00000000-0000-4000-8000-000000000001',
      action: 'report_options.read',
    });
    expect(options.warehouseRequiredViews).toEqual(['warehouse', 'inventory']);
    expect(options.views).toEqual(
      expect.arrayContaining(['warehouse', 'inventory', 'audit', 'logs']),
    );
  });
  it.each([
    {
      sell: '9007199254840993',
      reconciled_sell: '9007199254740993',
      actual: '9007199254740000',
      actual_margin: '993',
      actual_count: '1',
      total: '2',
    },
    {
      sell: '100000',
      reconciled_sell: null,
      actual: null,
      actual_margin: null,
      actual_count: '0',
      total: '1',
    },
    {
      sell: '0',
      reconciled_sell: '0',
      actual: '0',
      actual_margin: '0',
      actual_count: '1',
      total: '1',
    },
  ])(
    'exposes an exact paired seller total for the reconciled freight cohort: $actual_count/$total',
    async (freight) => {
      raw
        .mockResolvedValueOnce([{ allowed: true, owner: false }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([freight]);
      const result = await service.view(
        'finance',
        {
          actorScope: 'PLATFORM',
          platformUserId: '00000000-0000-4000-8000-000000000001',
          action: 'report_finance.read',
        },
        {},
      );
      const metrics = result.sections.find(
        (row) => row.id === 'freight',
      )?.metrics;
      expect(metrics?.find((row) => row.key === 'sellerFreight')?.value).toBe(
        freight.sell,
      );
      expect(
        metrics?.find((row) => row.key === 'reconciledSellerFreight'),
      ).toEqual({
        key: 'reconciledSellerFreight',
        value: freight.reconciled_sell,
        unit: 'VND',
        basis: 'matched_seller_and_reconciled_cost_rows',
      });
      if (freight.reconciled_sell !== null && freight.actual !== null)
        expect(BigInt(freight.reconciled_sell) - BigInt(freight.actual)).toBe(
          BigInt(freight.actual_margin ?? '0'),
        );
      expect(result.sections.find((row) => row.id === 'freight')?.status).toBe(
        freight.actual_count === freight.total ? 'AVAILABLE' : 'PARTIAL',
      );
    },
  );
});
