import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import type { PrismaService, OrcaDatabaseContext } from '@orca/db';
import type { OrderAddressDirectory } from '@orca/catalog';
import { SellerWithdrawalService } from './seller-withdrawal.service';

const id = '00000000-0000-4000-8000-000000000001',
  actor = '00000000-0000-4000-8000-000000000002';
const context: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  tenantId: id,
  sellerUserId: actor,
  action: 'withdrawal.create',
};
const address = {
  recipientName: 'Seller',
  recipientPhone: '0900000000',
  address: 'Registered street',
  provinceCode: '01',
  wardCode: '00001',
  version: 1,
};
const command = {
  clientRequestId: id,
  warehouseId: id,
  productId: id,
  lotId: id,
  qty: 1,
  addressVersion: 1,
};
function fixture() {
  const flags = { allowed: true, eligible: true };
  const choices = [
    {
      warehouseId: id,
      warehouseName: 'Warehouse',
      productId: id,
      sku: 'SKU',
      productName: 'Product',
      lotId: id,
      lotCode: 'LOT',
      availableQty: 2,
    },
  ];
  const raw = jest
    .fn()
    .mockImplementation(async (strings: TemplateStringsArray | Prisma.Sql) => {
      const query = Array.isArray(strings)
        ? strings.join('?')
        : (strings as Prisma.Sql).text;
      if (query.includes('orca_withdrawal_scope'))
        return [{ allowed: flags.allowed }];
      if (query.includes('orca_withdrawal_eligible'))
        return [{ eligible: flags.eligible }];
      return choices;
    });
  const tx = {
    $queryRaw: raw,
    $executeRaw: jest.fn(),
    sellerWithdrawalAddress: {
      findUnique: jest.fn().mockResolvedValue(address),
      create: jest.fn(),
      update: jest.fn(),
    },
    idempotencyKey: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    },
    product: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ declaredValue: new Prisma.Decimal(100000) }),
    },
    order: { create: jest.fn() },
    orderItem: { createMany: jest.fn() },
    orderStatusHistory: { createMany: jest.fn() },
    outboxEvent: { createMany: jest.fn() },
  };
  const db = {
    withOrcaContext: jest.fn(
      async (
        _context: OrcaDatabaseContext,
        run: (tx: Prisma.TransactionClient) => Promise<unknown>,
      ) => run(tx as unknown as Prisma.TransactionClient),
    ),
  };
  const directory = {
    get: jest
      .fn()
      .mockResolvedValue([{ type: 'WARD', code: '00001', parentCode: '01' }]),
  };
  const service = new SellerWithdrawalService(
    db as unknown as PrismaService,
    directory as unknown as OrderAddressDirectory,
  );
  return { service, db, tx, flags, choices, directory };
}
describe('SellerWithdrawalService', () => {
  it('denies platform, unrelated action and revoked Owner before any write', async () => {
    const f = fixture();
    await expect(
      f.service.options({
        actorScope: 'PLATFORM',
        platformUserId: actor,
        action: 'withdrawal.create',
      }),
    ).rejects.toMatchObject({ code: 'ORDERS.WITHDRAWAL_FORBIDDEN' });
    await expect(
      f.service.create({ ...context, action: 'orders.create' }, command),
    ).rejects.toMatchObject({ code: 'ORDERS.WITHDRAWAL_FORBIDDEN' });
    f.flags.allowed = false;
    await expect(f.service.create(context, command)).rejects.toMatchObject({
      code: 'ORDERS.WITHDRAWAL_FORBIDDEN',
    });
    expect(f.tx.order.create).not.toHaveBeenCalled();
  });
  it('rejects malformed cursors without reading data', async () => {
    const f = fixture();
    await expect(f.service.options(context, 'bad')).rejects.toMatchObject({
      code: 'ORDERS.INVALID_CURSOR',
    });
    expect(f.db.withOrcaContext).not.toHaveBeenCalled();
  });
  it('returns a bounded page with a continuation reference', async () => {
    const f = fixture();
    const first = f.choices[0];
    if (!first) throw new Error('Missing stock fixture');
    for (let i = 1; i < 201; i++)
      f.choices.push({
        ...first,
        lotId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      });
    const page = await f.service.options(context);
    expect(page.items).toHaveLength(200);
    expect(page.nextCursor).toContain('_');
    await f.service.options(context, page.nextCursor ?? undefined);
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(4);
  });
  it('does not save an invalid administrative address or stale version', async () => {
    const f = fixture(),
      input = { ...address, expectedVersion: 0 };
    await expect(
      f.service.registerAddress(
        { ...context, action: 'withdrawal.update' },
        { ...input, wardCode: '99999' },
      ),
    ).rejects.toMatchObject({ code: 'ORDERS.INVALID_ADDRESS' });
    await expect(
      f.service.registerAddress(
        { ...context, action: 'withdrawal.update' },
        { ...input, address: 'A different street' },
      ),
    ).rejects.toMatchObject({ code: 'ORDERS.STALE_VERSION' });
    expect(f.tx.sellerWithdrawalAddress.update).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('replays a committed address save after a lost response without another event', async () => {
    const f = fixture();
    expect(
      await f.service.registerAddress(
        { ...context, action: 'withdrawal.update' },
        { ...address, expectedVersion: 0 },
      ),
    ).toEqual(address);
    expect(f.tx.sellerWithdrawalAddress.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('versions an address update and emits an audit without recipient PII', async () => {
    const f = fixture();
    const result = await f.service.registerAddress(
      { ...context, action: 'withdrawal.update' },
      { ...address, expectedVersion: 1, address: 'New registered street' },
    );
    expect(result.version).toBe(2);
    expect(f.tx.sellerWithdrawalAddress.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ version: 2, updatedByUserId: actor }),
      }),
    );
    expect(
      JSON.stringify(f.tx.outboxEvent.createMany.mock.calls),
    ).not.toContain('New registered street');
  });
  it('creates the first registered address with version one', async () => {
    const f = fixture();
    f.tx.sellerWithdrawalAddress.findUnique.mockResolvedValue(null);
    expect(
      (
        await f.service.registerAddress(
          { ...context, action: 'withdrawal.update' },
          { ...address, expectedVersion: 0 },
        )
      ).version,
    ).toBe(1);
    expect(f.tx.sellerWithdrawalAddress.create).toHaveBeenCalledTimes(1);
  });
  it.each(['debt', 'address', 'stock', 'value'] as const)(
    'rejects %s without creating order, idempotency or outbox effects',
    async (mode) => {
      const f = fixture();
      if (mode === 'debt') f.flags.eligible = false;
      if (mode === 'address')
        f.tx.sellerWithdrawalAddress.findUnique.mockResolvedValue(null);
      if (mode === 'stock') f.choices.length = 0;
      if (mode === 'value')
        f.tx.product.findFirst.mockResolvedValue({
          declaredValue: new Prisma.Decimal(-1),
        });
      await expect(f.service.create(context, command)).rejects.toMatchObject({
        code: {
          debt: 'ORDERS.WITHDRAWAL_BLOCKED',
          address: 'ORDERS.STALE_VERSION',
          stock: 'ORDERS.WITHDRAWAL_STOCK_UNAVAILABLE',
          value: 'ORDERS.INVALID_DECLARED_VALUE',
        }[mode],
      });
      expect(f.tx.order.create).not.toHaveBeenCalled();
      expect(f.tx.idempotencyKey.create).not.toHaveBeenCalled();
      expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
    },
  );
  it('creates a zero COD named-lot order with a frozen registered address and durable replay', async () => {
    const f = fixture();
    const first = await f.service.create(context, command);
    expect(first.status).toBe('VALIDATED');
    expect(f.tx.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: 'WITHDRAWAL',
          recipientAddress: address.address,
          requestedLotId: id,
          requestedWarehouseId: id,
          codAmount: '0',
          withdrawalAddressVersion: 1,
        }),
      }),
    );
    const saved = f.tx.idempotencyKey.create.mock.calls[0]?.[0]?.data;
    f.tx.idempotencyKey.findUnique.mockResolvedValue(saved);
    f.flags.eligible = false;
    expect(await f.service.create(context, command)).toMatchObject({
      orderId: first.orderId,
      replayed: true,
    });
    expect(f.tx.order.create).toHaveBeenCalledTimes(1);
    await expect(
      f.service.create(context, { ...command, qty: 2 }),
    ).rejects.toMatchObject({ code: 'ORDERS.IDEMPOTENCY_CONFLICT' });
  });
  it('returns authorized location data only after the live scope check', async () => {
    const f = fixture();
    expect(await f.service.locations(context)).toHaveLength(1);
    f.flags.allowed = false;
    await expect(f.service.locations(context)).rejects.toMatchObject({
      code: 'ORDERS.WITHDRAWAL_FORBIDDEN',
    });
    expect(f.directory.get).toHaveBeenCalledTimes(1);
  });
  it('suggests shop address from contract profile and matches admin codes when no address is saved', async () => {
    const f = fixture();
    f.tx.sellerWithdrawalAddress.findUnique.mockResolvedValue(null);
    f.directory.get.mockResolvedValue([
      {
        type: 'PROVINCE',
        code: '79',
        name: 'Thành phố Hồ Chí Minh',
        parentCode: null,
      },
      {
        type: 'WARD',
        code: '26734',
        name: 'Phường Bến Nghé',
        parentCode: '79',
      },
    ]);
    Object.assign(f.tx, {
      tenant: { findFirst: jest.fn().mockResolvedValue({ name: 'Shop Co' }) },
      tenantSetting: {
        findFirst: jest.fn().mockResolvedValue({ value: '0901111222' }),
      },
      user: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ fullName: 'Owner Name', phone: '0903333444' }),
      },
      contractSigningRequest: {
        findFirst: jest.fn().mockResolvedValue({
          snapshot: {
            businessProfile: {
              representativeName: 'Nguyễn Văn Shop',
              legalName: 'Shop Co',
              phone: '+84909998888',
              address: '12 Lê Lợi, Phường Bến Nghé, TP. Hồ Chí Minh',
            },
          },
        }),
      },
    });
    const legacyDefault = await f.service.options(context);
    expect('suggestedAddress' in legacyDefault).toBe(false);
    expect(legacyDefault.address).toBeNull();

    const res = await f.service.options(context, undefined, true);
    expect(res.address).toBeNull();
    expect(res.suggestedAddress).toEqual({
      recipientName: 'Nguyễn Văn Shop',
      recipientPhone: '0909998888',
      address: '12 Lê Lợi',
      provinceCode: '79',
      wardCode: '26734',
    });
  });
  it('falls back to tenant/owner contacts when contract signing snapshot is unavailable', async () => {
    const f = fixture();
    f.tx.sellerWithdrawalAddress.findUnique.mockResolvedValue(null);
    Object.assign(f.tx, {
      tenant: { findFirst: jest.fn().mockResolvedValue({ name: 'Shop Co' }) },
      tenantSetting: {
        findFirst: jest.fn().mockResolvedValue({ value: '0901111222' }),
      },
      user: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ fullName: 'Owner Name', phone: '0903333444' }),
      },
      contractSigningRequest: {
        findFirst: jest.fn().mockRejectedValue(new Error('rls')),
      },
    });
    const res = await f.service.options(context, undefined, true);
    expect(res.suggestedAddress).toEqual({
      recipientName: 'Owner Name',
      recipientPhone: '0901111222',
      address: '',
      provinceCode: '',
      wardCode: '',
    });
  });
  it('returns null suggestedAddress when requested with an address already registered or a cursor, and omits the key by default', async () => {
    const f = fixture();
    const defaultSaved = await f.service.options(context);
    expect('suggestedAddress' in defaultSaved).toBe(false);
    const withSaved = await f.service.options(context, undefined, true);
    expect(withSaved.suggestedAddress).toBeNull();
    f.tx.sellerWithdrawalAddress.findUnique.mockResolvedValue(null);
    const withCursor = await f.service.options(
      context,
      `${id}_${id}_${id}`,
      true,
    );
    expect(withCursor.suggestedAddress).toBeNull();
  });
});
