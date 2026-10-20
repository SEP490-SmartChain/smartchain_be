import type { ConfigService } from '@nestjs/config';
import type { ManagedSheetSetupService } from './managed-sheet-setup.service';
import type { PrismaService } from '@orca/db';

import {
  parseSheetBindings,
  SellerSheetConnectionService,
} from './seller-sheet-connection.service';

const tenantId = '00000000-0000-4000-8000-000000000001';
const binding = {
  tenantId,
  spreadsheetId: 'test_spreadsheet_identifier_12345',
  sheetId: '123',
  name: 'Orders',
};
const context = {
  tenantId,
  actorScope: 'TENANT',
  sellerUserId: 'test-owner',
  action: 'orders.create',
} as const;
describe('Seller sheet connection', () => {
  it('returns only the authenticated seller binding and actual last received time', async () => {
    const order = {
      findFirst: jest
        .fn()
        .mockResolvedValue({ createdAt: new Date('2026-10-15T00:00:00Z') }),
    };
    const db = {
      withOrcaActor: jest
        .fn()
        .mockImplementation(
          (
            _context: unknown,
            action: (tx: { order: typeof order }) => unknown,
          ) => action({ order }),
        ),
    };
    const config = {
      get: jest.fn().mockReturnValue(JSON.stringify([binding])),
    };
    const service = new SellerSheetConnectionService(
      config as unknown as ConfigService,
      db as unknown as PrismaService,
    );
    expect(await service.get(context)).toEqual({
      status: 'CONFIGURED',
      name: 'Orders',
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${binding.spreadsheetId}/edit#gid=123`,
      pollIntervalSeconds: 60,
      lastOrderReceivedAt: '2026-10-15T00:00:00.000Z',
    });
    expect(order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId, sourceChannel: 'Google Sheets' },
        select: { createdAt: true },
      }),
    );
    expect(db.withOrcaActor).toHaveBeenCalledWith(
      { ...context, action: 'orders.read' },
      expect.any(Function),
    );
    order.findFirst.mockClear();
    expect(
      await service.get({
        ...context,
        tenantId: '00000000-0000-4000-8000-000000000002',
      }),
    ).toEqual({
      status: 'NOT_CONFIGURED',
      name: null,
      spreadsheetUrl: null,
      pollIntervalSeconds: null,
      lastOrderReceivedAt: null,
    });
    expect(order.findFirst).not.toHaveBeenCalled();
  });
  it('offers an upgrade only for managed legacy bindings and exposes only safe archive URLs', async () => {
    const current = {
      status: 'CONNECTED',
      metadata: {
        ...binding,
        templateVersion: undefined as string | undefined,
        channelKey: 'never-expose',
      },
    };
    const managed = {
      current: jest.fn().mockResolvedValue(current),
      available: () => true,
    };
    const db = {
      withOrcaActor: jest
        .fn()
        .mockImplementation(
          (_context: unknown, work: (tx: unknown) => unknown) =>
            work({ order: { findFirst: async () => null } }),
        ),
    };
    const config = { get: () => '[]' };
    const service = new SellerSheetConnectionService(
      config as unknown as ConfigService,
      db as unknown as PrismaService,
      managed as unknown as ManagedSheetSetupService,
    );
    expect(await service.get(context)).toMatchObject({
      status: 'CONFIGURED',
      upgradeAvailable: true,
    });
    current.metadata.templateVersion = '4';
    managed.current.mockResolvedValue({
      ...current,
      metadata: {
        ...current.metadata,
        previousSpreadsheetId: 'old_document_identifier_12345',
        previousSheetId: '12',
      },
    });
    const upgraded = await service.get(context);
    expect(upgraded).toMatchObject({
      upgradeAvailable: false,
      previousSpreadsheetUrl:
        'https://docs.google.com/spreadsheets/d/old_document_identifier_12345/edit#gid=12',
    });
    expect(JSON.stringify(upgraded)).not.toContain('never-expose');
    managed.current.mockResolvedValue({
      ...current,
      metadata: {
        ...current.metadata,
        previousSpreadsheetId: 'https://evil.example.test',
        previousSheetId: '12',
      },
    });
    expect(await service.get(context)).not.toHaveProperty(
      'previousSpreadsheetUrl',
    );
  });
  it('rejects arbitrary links, duplicate tenants and shared tables across sellers', () => {
    for (const records of [
      [{ ...binding, spreadsheetId: 'https://evil.example.test' }],
      [{ ...binding, sheetId: '1&redirect=evil' }],
      [binding, binding],
      [
        binding,
        {
          ...binding,
          tenantId: '00000000-0000-4000-8000-000000000002',
          sheetId: '456',
        },
      ],
      [
        binding,
        { ...binding, tenantId: '00000000-0000-4000-8000-000000000002' },
      ],
    ])
      expect(() => parseSheetBindings(JSON.stringify(records))).toThrow();
    expect(parseSheetBindings('[]')).toEqual([]);
  });
});
