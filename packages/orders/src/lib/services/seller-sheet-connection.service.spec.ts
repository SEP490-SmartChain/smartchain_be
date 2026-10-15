import type { ConfigService } from '@nestjs/config';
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
