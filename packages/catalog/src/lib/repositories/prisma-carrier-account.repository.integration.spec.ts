import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { CredentialCrypto } from '../adapters/credential-crypto';
import { CatalogClock } from '../adapters/catalog-clock';
import { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import { CarrierPingHttpClient } from '../ports/carrier-ping-http.client';
import { CarrierPingService } from '../services/carrier-ping.service';
import { CarrierAccountService } from '../services/carrier-account.service';
import { PrismaCarrierAccountRepository } from './prisma-carrier-account.repository';
import { CarrierAccountListQueryDto } from '../dto/carrier-account.dto';

const integration =
  process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL']
    ? describe
    : describe.skip;
jest.setTimeout(30000);
integration('Platform carrier accounts with PostgreSQL RLS', () => {
  let owner: PrismaClient, db: PrismaService, service: CarrierAccountService;
  const adminId = randomUUID(),
    warehouseId = randomUUID(),
    otherWarehouseId = randomUUID(),
    tenantId = randomUUID(),
    sellerId = randomUUID();
  let carrierId: string;
  const context: OrcaPlatformRlsContext = {
    actorScope: 'PLATFORM',
    platformUserId: adminId,
    action: 'carrier.read',
  };
  const http = { request: jest.fn() } satisfies Pick<
    CarrierPingHttpClient,
    'request'
  >;
  const key = randomBytes(32).toString('hex');
  const crypto = new CredentialCrypto(
    new ConfigService({ CREDENTIAL_ENCRYPTION_KEY: key }),
  );
  const input = () => ({
    warehouseId,
    carrierId,
    environment: 'SANDBOX' as const,
    credentials: { apiToken: 'synthetic-test-token', shopId: '12345' },
    pickupMapping: { shop_id: '12345' },
  });
  beforeAll(async () => {
    for (const name of ['AUTH_TEST_OWNER_URL', 'AUTH_TEST_APP_URL'])
      if (!new URL(process.env[name]!).pathname.endsWith('_test'))
        throw new Error('Dedicated test database required');
    owner = new PrismaClient({
      datasourceUrl: process.env['AUTH_TEST_OWNER_URL'],
    });
    db = new PrismaService({ datasourceUrl: process.env['AUTH_TEST_APP_URL'] });
    const adminRole = await owner.role.upsert({
      where: { code: 'ORCA_ADMIN' },
      create: { code: 'ORCA_ADMIN', name: 'Admin' },
      update: {},
    });
    const sellerRole = await owner.role.upsert({
      where: { code: 'SELLER_OWNER' },
      create: { code: 'SELLER_OWNER', name: 'Seller' },
      update: {},
    });
    await owner.platformUser.create({
      data: {
        id: adminId,
        email: `${adminId}@example.test`,
        fullName: 'Admin test',
        passwordHash: 'test-only',
      },
    });
    await owner.platformUserRole.create({
      data: { platformUserId: adminId, roleId: adminRole.id },
    });
    await owner.tenant.create({
      data: { id: tenantId, name: 'Test seller', slug: `account-${tenantId}` },
    });
    await owner.user.create({
      data: {
        id: sellerId,
        tenantId,
        email: `${sellerId}@example.test`,
        fullName: 'Seller test',
        passwordHash: 'test-only',
      },
    });
    await owner.userRole.create({
      data: { userId: sellerId, tenantId, roleId: sellerRole.id },
    });
    await owner.warehouse.createMany({
      data: [warehouseId, otherWarehouseId].map((id) => ({
        id,
        tenantId: null,
        ownershipScope: 'PLATFORM' as const,
        code: `CA-${id}`,
        name: 'Test warehouse',
        address: 'Test',
        provinceCode: '01',
        wardCode: '001',
        latitude: 0,
        longitude: 0,
        dailyCapacity: 100,
      })),
    });
    const carrier = await owner.carrier.upsert({
      where: { code: 'GHN' },
      create: { code: 'GHN', name: 'GHN' },
      update: {},
    });
    carrierId = carrier.id;
    const ping = new CarrierPingService(
      http as CarrierPingHttpClient,
      new CarrierEndpointResolver(db),
      new CatalogClock(),
      new ConfigService({}),
    );
    service = new CarrierAccountService(
      new PrismaCarrierAccountRepository(db),
      crypto,
      ping,
      new ConfigService({ CREDENTIAL_ENCRYPTION_KEY_VERSION: 'test-v1' }),
    );
  });
  beforeEach(async () => {
    await owner.carrierAccount.deleteMany({
      where: { warehouseId: { in: [warehouseId, otherWarehouseId] } },
    });
    http.request.mockReset();
    http.request.mockResolvedValue({ status: 200, data: { code: 200 } });
  });
  afterAll(async () => {
    if (!owner) return;
    await owner.carrierAccount.deleteMany({
      where: { warehouseId: { in: [warehouseId, otherWarehouseId] } },
    });
    await owner.warehouse.deleteMany({
      where: { id: { in: [warehouseId, otherWarehouseId] } },
    });
    await owner.platformUserRole.deleteMany({
      where: { platformUserId: adminId },
    });
    await owner.platformUser.deleteMany({ where: { id: adminId } });
    await owner.userRole.deleteMany({ where: { userId: sellerId } });
    await owner.user.deleteMany({ where: { id: sellerId } });
    await owner.tenant.deleteMany({ where: { id: tenantId } });
    await Promise.all([owner.$disconnect(), db.$disconnect()]);
  });
  it('CA-01/05/08: live ping precedes persistence, sandbox URL and encrypted storage', async () => {
    http.request.mockImplementation(async () => {
      expect(await owner.carrierAccount.count({ where: { warehouseId } })).toBe(
        0,
      );
      return { status: 200, data: { code: 200 } };
    });
    const result = await service.create(context, input());
    expect(result.status).toBe('CONNECTED');
    expect(JSON.stringify(result)).not.toContain(input().credentials.apiToken);
    expect(result).not.toHaveProperty('encryptedCredentials');
    const stored = await owner.carrierAccount.findUniqueOrThrow({
      where: { id: result.id },
    });
    expect(JSON.stringify(stored.encryptedCredentials)).not.toContain(
      input().credentials.apiToken,
    );
    expect(crypto.decrypt(stored.encryptedCredentials)['apiToken']).toBe(
      input().credentials.apiToken,
    );
    expect(http.request.mock.calls[0]?.[0].url).toContain(
      'dev-online-gateway.ghn.vn',
    );
    expect(stored.keyVersion).toBe('test-v1');
  });
  it('audits create, update, connectivity test and revoke without credentials', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    try {
      const created = await service.create(context, input());
      await service.update(context, created.id, {
        pickupMapping: input().pickupMapping,
      });
      await service.test(context, created.id);
      await service.revoke(context, created.id);
      const records = log.mock.calls
        .map(([record]) => record)
        .filter(
          (record: unknown) =>
            typeof record === 'object' && record !== null && 'audit' in record,
        );
      expect(records).toEqual(
        expect.arrayContaining(
          ['created', 'updated', 'tested', 'revoked'].map((action) =>
            expect.objectContaining({
              actor_scope: 'PLATFORM',
              user_id: adminId,
              action: `carrier_account.${action}`,
              entity_id: created.id,
            }),
          ),
        ),
      );
      const serialized = JSON.stringify(records);
      expect(serialized).not.toContain(input().credentials.apiToken);
      expect(serialized).not.toContain('encryptedCredentials');
      expect(serialized).not.toContain('pickupMapping');
    } finally {
      log.mockRestore();
    }
  });
  it('CA-02: failed create/update leaves the database unchanged', async () => {
    http.request.mockResolvedValue({
      status: 401,
      data: { message: 'synthetic-test-token' },
    });
    await expect(service.create(context, input())).rejects.toMatchObject({
      code: 'CARRIER_ACCOUNT.PING_FAILED',
    });
    expect(await owner.carrierAccount.count({ where: { warehouseId } })).toBe(
      0,
    );
    http.request.mockResolvedValue({ status: 200, data: { code: 200 } });
    const account = await service.create(context, input());
    const before = await owner.carrierAccount.findUniqueOrThrow({
      where: { id: account.id },
    });
    http.request.mockRejectedValue(new Error('leaked-secret-token'));
    await expect(
      service.update(context, account.id, {
        credentials: { apiToken: 'new-test-token', shopId: '12345' },
      }),
    ).rejects.toMatchObject({ code: 'CARRIER_ACCOUNT.PING_FAILED' });
    expect(
      await owner.carrierAccount.findUniqueOrThrow({
        where: { id: account.id },
      }),
    ).toEqual(before);
  });
  it('CA-03/04: concurrent creates have one winner; revoke permits replacement', async () => {
    const results = await Promise.allSettled([
      service.create(context, input()),
      service.create(context, input()),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({
      code: 'CARRIER_ACCOUNT.ALREADY_CONFIGURED',
    });
    const existing = await owner.carrierAccount.findFirstOrThrow({
      where: { warehouseId },
    });
    await service.revoke(context, existing.id);
    expect((await service.create(context, input())).id).not.toBe(existing.id);
    expect(
      (
        await owner.carrierAccount.findUniqueOrThrow({
          where: { id: existing.id },
        })
      ).status,
    ).toBe('REVOKED');
  });
  it('mapping-only update does not ping and stale writes conflict', async () => {
    const account = await service.create(context, input());
    http.request.mockClear();
    await service.update(context, account.id, {
      pickupMapping: { shop_id: '12345' },
    });
    expect(http.request).not.toHaveBeenCalled();
    const repository = new PrismaCarrierAccountRepository(db);
    await expect(
      repository.update(context, account.id, account.updatedAt, {
        status: 'FAILED',
      }),
    ).rejects.toMatchObject({ code: 'CARRIER_ACCOUNT.STALE_ACCOUNT' });
  });
  it('CA-06: seller cannot read or write platform accounts under actual app role', async () => {
    await service.create(context, input());
    const seller = {
      actorScope: 'TENANT' as const,
      sellerUserId: sellerId,
      tenantId,
      action: 'carrier.read' as const,
    };
    expect(
      await db.withOrcaContext(seller, (tx) => tx.carrierAccount.count()),
    ).toBe(0);
    await expect(
      db.withOrcaContext({ ...seller, action: 'carrier.create' }, (tx) =>
        tx.carrierAccount.create({
          data: {
            warehouseId,
            carrierId,
            environment: 'PRODUCTION',
            pickupMapping: { shop_id: '12345' },
            authType: 'API_TOKEN',
            encryptedCredentials: {},
            maskedPreview: 'test',
            status: 'CONNECTED',
            keyVersion: 'test',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security/);
  });
  it('list filters are bounded, scoped and contain only safe projection fields', async () => {
    await service.create(context, input());
    await service.create(context, {
      ...input(),
      warehouseId: otherWarehouseId,
    });
    const page = await service.list(context, {
      ...new CarrierAccountListQueryDto(),
      warehouseId,
      environment: 'SANDBOX',
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.warehouseId).toBe(warehouseId);
    expect(JSON.stringify(page)).not.toContain('synthetic-test-token');
    expect(page.items[0]).not.toHaveProperty('encryptedCredentials');
  });
});
