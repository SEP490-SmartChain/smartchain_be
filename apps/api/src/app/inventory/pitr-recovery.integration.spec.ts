import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Module, ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  AuthGuard,
  IamService,
  PlatformStaffService,
  type AuthPrincipal,
} from '@orca/iam';
import { InventoryModule } from '@orca/inventory';
import {
  ApplicationError,
  EvidenceStorage,
  UploadRateLimiter,
  type EvidenceObject,
} from '@orca/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { InventoryStocksController } from './inventory-stocks.controller';
import { InventoryWorkflowController } from './inventory-workflow.controller';

// The runner supplies only newly created loopback databases. Never fall back to project URLs.
const phase = process.env['PITR_RECOVERY_PHASE'];
function databaseUrl(key: string): string {
  const value = process.env[key] ?? '';
  const url = new URL(value);
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    url.hostname !== '127.0.0.1' ||
    url.pathname !== '/orca_test'
  )
    throw new Error('PITR recovery requires its disposable runner');
  return value;
}
interface Fixture {
  warehouseId: string;
  managerId: string;
  staffId: string;
  sellerIds: string[];
  tenantIds: string[];
  stocks: {
    id: string;
    productId: string;
    binId: string;
    binCode: string;
    sku: string;
    lotCode: string;
  }[];
  planId: string;
  post: { operationId: string; expectedVersion: number };
  returnId: string;
}
function required<T>(value: T | undefined): T {
  if (value === undefined)
    throw new Error('Required PITR fixture entry is missing');
  return value;
}
interface CountPage {
  items: {
    id: string;
    version: number;
    status: string;
    lines: { id: string; expectedQty?: number }[];
  }[];
}
interface CommandResult {
  id: string;
  version: number;
  status: string;
}
const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
  'base64',
);
const image = {
  contentType: 'image/png' as const,
  fileSizeBytes: imageBytes.length,
  sha256: createHash('sha256').update(imageBytes).digest('hex'),
};

/** Test object-storage boundary with real uploaded bytes, checksum verification and persistent files. */
class LocalEvidence extends EvidenceStorage {
  private readonly uploads = new Map<string, EvidenceObject>();
  readonly server = createServer((req, res) => {
    void (async () => {
      const entry = this.uploads.get(req.url ?? '');
      if (req.method !== 'PUT' || !entry) {
        res.writeHead(403).end();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > 5 * 1024 * 1024) throw new Error('Evidence is too large');
        chunks.push(bytes);
      }
      const bytes = Buffer.concat(chunks);
      if (
        size !== entry.fileSizeBytes ||
        createHash('sha256').update(bytes).digest('hex') !== entry.sha256 ||
        req.headers['content-type'] !== entry.contentType
      )
        throw new Error('Uploaded evidence does not match its signature');
      writeFileSync(this.filename(entry.objectKey), bytes, { flag: 'wx' });
      res.writeHead(200).end();
    })().catch(() => {
      res.writeHead(400).end();
    });
  });
  constructor(private readonly directory: string) {
    super();
    mkdirSync(directory, { recursive: true });
  }
  private filename(key: string): string {
    return path.join(
      this.directory,
      createHash('sha256').update(key).digest('hex'),
    );
  }
  async signUpload(object: EvidenceObject) {
    const token = `/${randomUUID()}`;
    this.uploads.set(token, object);
    const address = this.server.address() as AddressInfo;
    return {
      method: 'PUT' as const,
      uploadUrl: `http://127.0.0.1:${address.port}${token}`,
      headers: { 'content-type': object.contentType },
      expiresInSeconds: 60,
    };
  }
  async verify(object: EvidenceObject): Promise<void> {
    const bytes = readFileSync(this.filename(object.objectKey));
    if (
      bytes.length !== object.fileSizeBytes ||
      createHash('sha256').update(bytes).digest('hex') !== object.sha256
    )
      throw new Error('Evidence bytes failed verification');
  }
  async signDownload(): Promise<never> {
    throw new Error('Downloads are outside the PITR smoke');
  }
}

(phase ? describe : describe.skip)('PITR real ORCA HTTP recovery', () => {
  let owner: PrismaClient,
    appDb: PrismaService,
    http: INestApplication,
    base: string,
    storage: LocalEvidence;
  let fixture: Fixture;
  const directory = process.env['PITR_RECOVERY_DIRECTORY'] ?? '';
  const actors = new Map<string, AuthPrincipal>();
  const result: Record<string, unknown> = {};
  const file = (name: string) => path.join(directory, name);
  const countPath = () =>
    `/v1/warehouses/${fixture.warehouseId}/inventory-workflows/counts`;
  function actor(
    id: string,
    role: AuthPrincipal['roles'][number],
    tenantId: string | null = null,
  ): AuthPrincipal {
    return {
      userId: id,
      tenantId,
      actorScope: tenantId ? 'TENANT' : 'PLATFORM',
      roles: [role],
      permissions: [],
      warehouseIds: [fixture.warehouseId],
      email: 'pitr@example.test',
      fullName: 'PITR synthetic',
      phone: null,
      avatarUrl: null,
      sessionId: randomUUID(),
    };
  }
  async function call(identity: string, route: string, body?: unknown) {
    const response = await fetch(`${base}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${identity}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload: unknown = await response.json();
    return { response, payload };
  }
  async function request<T>(
    identity: string,
    route: string,
    body?: unknown,
    status = 200,
  ): Promise<T> {
    const { response, payload } = await call(identity, route, body);
    expect({ status: response.status, payload }).toMatchObject({
      status,
      payload: { success: true },
    });
    if (!payload || typeof payload !== 'object' || !('data' in payload))
      throw new Error('Missing API envelope');
    return payload.data as T;
  }
  async function principal(
    roleCode: 'WAREHOUSE_MANAGER' | 'WAREHOUSE_STAFF' | 'SELLER_OWNER',
    tenantId?: string,
  ): Promise<string> {
    const role = await owner.role.upsert({
      where: { code: roleCode },
      create: { code: roleCode, name: roleCode },
      update: {},
    });
    const id = randomUUID();
    if (tenantId) {
      await owner.user.create({
        data: {
          id,
          tenantId,
          email: `${id}@example.test`,
          fullName: roleCode,
          passwordHash: 'synthetic-pitr',
          status: 'ACTIVE',
        },
      });
      await owner.userRole.create({
        data: { userId: id, tenantId, roleId: role.id },
      });
    } else {
      await owner.platformUser.create({
        data: {
          id,
          email: `${id}@example.test`,
          fullName: roleCode,
          passwordHash: 'synthetic-pitr',
          status: 'ACTIVE',
        },
      });
      await owner.platformUserRole.create({
        data: { id: randomUUID(), platformUserId: id, roleId: role.id },
      });
      await owner.platformUserWarehouse.create({
        data: {
          id: randomUUID(),
          platformUserId: id,
          warehouseId: fixture.warehouseId,
        },
      });
    }
    return id;
  }
  async function seed(): Promise<void> {
    const warehouse = await owner.warehouse.create({
      data: {
        id: randomUUID(),
        code: randomUUID(),
        name: 'PITR synthetic warehouse',
        address: 'Synthetic',
        provinceCode: '01',
        wardCode: '00001',
        latitude: 21,
        longitude: 105,
        dailyCapacity: 1000,
      },
    });
    fixture = {
      warehouseId: warehouse.id,
      managerId: '',
      staffId: '',
      tenantIds: [],
      sellerIds: [],
      stocks: [],
      planId: '',
      post: { operationId: randomUUID(), expectedVersion: 3 },
      returnId: '',
    };
    fixture.managerId = await principal('WAREHOUSE_MANAGER');
    fixture.staffId = await principal('WAREHOUSE_STAFF');
    for (const quantity of [12, 7]) {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'PITR synthetic seller',
          slug: randomUUID(),
        },
      });
      fixture.tenantIds.push(tenant.id);
      fixture.sellerIds.push(await principal('SELLER_OWNER', tenant.id));
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          sku: randomUUID(),
          name: 'PITR synthetic product',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '0',
          trackExpiry: false,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          productId: product.id,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          firstReceivedAt: new Date(),
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          warehouseId: warehouse.id,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          stockState: 'SELLABLE',
          onHandQty: quantity,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      // Historical opening balances are fixture seed; all subsequent count commands run via HTTP/app role.
      await owner.inventoryTransaction.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          warehouseId: warehouse.id,
          productId: product.id,
          stockId: stock.id,
          lotId: lot.id,
          binId: bin.id,
          type: 'RECEIVE',
          onHandDelta: quantity,
          reservedDelta: 0,
          onHandAfter: quantity,
          reservedAfter: 0,
          refType: 'pitr_opening',
          refId: randomUUID(),
          operationKey: randomUUID(),
          actorScope: 'PLATFORM',
          actorPlatformUserId: fixture.staffId,
        },
      });
      fixture.stocks.push({
        id: stock.id,
        productId: product.id,
        binId: bin.id,
        binCode: bin.code,
        sku: product.sku,
        lotCode: lot.lotCode,
      });
      if (quantity === 12) {
        const order = await owner.order.create({
          data: {
            id: randomUUID(),
            tenantId: tenant.id,
            externalOrderCode: randomUUID(),
            sourceChannel: 'PITR',
            recipientName: 'Synthetic',
            recipientPhone: '0000000000',
            recipientAddress: 'Synthetic',
            toProvinceCode: '01',
            toWardCode: '00001',
            declaredValue: 0,
            codAmount: 0,
            totalAmount: 0,
            shippingFeePayer: 'SENDER',
            customerShippingFee: 0,
            status: 'DELIVERED',
          },
        });
        const parcel = await owner.fulfillmentOrder.create({
          data: {
            id: randomUUID(),
            tenantId: tenant.id,
            parentOrderId: order.id,
            warehouseId: warehouse.id,
            sequenceNo: 1,
            codAmount: 0,
            chargeableWeightG: 100,
            status: 'STOCK_RESERVED',
          },
        });
        const returned = await owner.returnOrder.create({
          data: {
            id: randomUUID(),
            tenantId: tenant.id,
            fulfillmentOrderId: parcel.id,
            originWarehouseId: warehouse.id,
            returnKind: 'POST_DELIVERY',
            status: 'REQUESTED',
            requestedAt: new Date(),
            reason: 'Historical synthetic return request',
          },
        });
        fixture.returnId = returned.id;
      }
    }
  }
  async function snapshot() {
    const tenantIds = fixture.tenantIds;
    return {
      stocks: await owner.inventoryStock.findMany({
        where: { tenantId: { in: tenantIds } },
        orderBy: { id: 'asc' },
        select: { id: true, onHandQty: true, reservedQty: true, version: true },
      }),
      movements: await owner.inventoryTransaction.findMany({
        where: { tenantId: { in: tenantIds } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          stockId: true,
          type: true,
          onHandDelta: true,
          reservedDelta: true,
          operationKey: true,
        },
      }),
      counts: await owner.cycleCount.findMany({
        where: { warehouseId: fixture.warehouseId },
        orderBy: { id: 'asc' },
        select: { id: true, status: true, version: true },
      }),
      operations: await owner.cycleCountOperation.findMany({
        where: { warehouseId: fixture.warehouseId },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          operationId: true,
          requestHash: true,
          result: true,
        },
      }),
      returns: await owner.returnOrder.findMany({
        where: { tenantId: { in: tenantIds } },
        select: { id: true, status: true, version: true },
      }),
    };
  }
  async function approvedPlan(observedQty: number): Promise<CommandResult> {
    const stock = required(fixture.stocks[0]);
    const created = await request<CommandResult>(
      'manager',
      countPath(),
      {
        operationId: randomUUID(),
        binIds: [stock.binId],
        assigneeId: fixture.staffId,
        reason: 'PITR physical count',
      },
      201,
    );
    const page = await request<CountPage>('staff', countPath());
    const line = required(
      required(page.items.find((row) => row.id === created.id)).lines[0],
    );
    expect(line).not.toHaveProperty('expectedQty');
    const signed = await request<{
      uploadUrl: string;
      headers: Record<string, string>;
    }>(
      'staff',
      `${countPath()}/${created.id}/evidence?lineId=${line.id}`,
      image,
    );
    expect(
      (
        await fetch(signed.uploadUrl, {
          method: 'PUT',
          headers: signed.headers,
          body: imageBytes,
        })
      ).status,
    ).toBe(200);
    await request('staff', `${countPath()}/${created.id}/observation`, {
      operationId: randomUUID(),
      expectedVersion: 1,
      lineId: line.id,
      binScan: stock.binCode,
      skuScan: stock.sku,
      lotScan: stock.lotCode,
      observedQty,
      evidence: image,
    });
    return request<CommandResult>(
      'manager',
      `${countPath()}/${created.id}/review`,
      {
        operationId: randomUUID(),
        expectedVersion: 2,
        decision: 'APPROVE',
        reason: 'Physical evidence reviewed',
      },
    );
  }
  beforeAll(async () => {
    if (
      !directory ||
      !['seed', 'after-backup', 'restored'].includes(phase ?? '')
    )
      throw new Error('Unknown PITR test phase');
    owner = new PrismaClient({
      datasources: { db: { url: databaseUrl('PITR_TEST_OWNER_URL') } },
    });
    appDb = new PrismaService({
      datasources: { db: { url: databaseUrl('PITR_TEST_APP_URL') } },
    });
    expect(
      await appDb.$queryRaw`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user`,
    ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    if (phase === 'seed') await seed();
    else
      fixture = JSON.parse(
        readFileSync(file('fixture.json'), 'utf8'),
      ) as Fixture;
    actors.set('manager', actor(fixture.managerId, 'WAREHOUSE_MANAGER'));
    actors.set('staff', actor(fixture.staffId, 'WAREHOUSE_STAFF'));
    for (let i = 0; i < fixture.sellerIds.length; i++)
      actors.set(
        `seller-${i}`,
        actor(
          required(fixture.sellerIds[i]),
          'SELLER_OWNER',
          required(fixture.tenantIds[i]),
        ),
      );
    storage = new LocalEvidence(file('evidence-bytes'));
    await new Promise<void>((resolve) =>
      storage.server.listen(0, '127.0.0.1', resolve),
    );
    @Module({
      providers: [
        { provide: EvidenceStorage, useValue: storage },
        {
          provide: UploadRateLimiter,
          useValue: {
            consume: async () => {
              throw new Error('Receipt uploads are outside this count drill');
            },
          },
        },
      ],
      exports: [EvidenceStorage, UploadRateLimiter],
    })
    class PitrStorageModule {}
    const module = await Test.createTestingModule({
      imports: [InventoryModule.withEvidenceStorage(PitrStorageModule)],
      controllers: [InventoryWorkflowController, InventoryStocksController],
      providers: [
        {
          provide: IamService,
          useValue: {
            authenticate: async (token: string) => {
              const identity = actors.get(token);
              if (!identity)
                throw new ApplicationError({
                  category: 'AUTHENTICATION',
                  code: 'AUTH.UNAUTHENTICATED',
                  message: 'Synthetic PITR session required',
                });
              return identity;
            },
          },
        },
        { provide: PlatformStaffService, useValue: {} },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(appDb)
      .compile();
    http = module.createNestApplication();
    http.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await http.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(http.getHttpServer().address() as AddressInfo).port}`;
  }, 60000);
  afterAll(async () => {
    await http?.close();
    if (storage)
      await new Promise<void>((resolve, reject) =>
        storage.server.close((error) => (error ? reject(error) : resolve())),
      );
    await appDb?.$disconnect();
    await owner?.$disconnect();
  });
  it('preserves real business effects through WAL recovery and continues scoped HTTP commands without replay effects', async () => {
    if (phase === 'seed') {
      const approved = await approvedPlan(9);
      fixture.planId = approved.id;
      fixture.post.expectedVersion = approved.version;
      writeFileSync(file('fixture.json'), JSON.stringify(fixture));
      result.seeded = { stockPositions: 2, returnOrders: 1, approvedCounts: 1 };
    } else if (phase === 'after-backup') {
      await request(
        'manager',
        `${countPath()}/${fixture.planId}/post`,
        fixture.post,
      );
      const expected = await snapshot();
      expect(
        expected.movements.filter((row) => row.type === 'COUNT_ADJUST'),
      ).toHaveLength(1);
      expect(
        expected.stocks.find((row) => row.id === required(fixture.stocks[0]).id)
          ?.onHandQty,
      ).toBe(9);
      writeFileSync(file('expected.json'), JSON.stringify(expected));
      result.postedAfterBackup = true;
    } else {
      const before = await snapshot();
      expect(before).toEqual(
        JSON.parse(readFileSync(file('expected.json'), 'utf8')),
      );
      result.datasetMatches = true;
      await request(
        'manager',
        `${countPath()}/${fixture.planId}/post`,
        fixture.post,
      );
      expect(await snapshot()).toEqual(before);
      result.replayNoDoubleEffect = true;
      const first = await request<{ productId: string }[]>(
        'seller-0',
        '/v1/inventory/stocks',
      );
      const second = await request<{ productId: string }[]>(
        'seller-1',
        '/v1/inventory/stocks',
      );
      expect(first.map((row) => row.productId)).toEqual([
        required(fixture.stocks[0]).productId,
      ]);
      expect(second.map((row) => row.productId)).toEqual([
        required(fixture.stocks[1]).productId,
      ]);
      expect(
        (
          await call(
            'staff',
            `${countPath()}/${fixture.planId}/post`,
            fixture.post,
          )
        ).response.status,
      ).toBe(403);
      expect((await call('seller-1', countPath())).response.status).toBe(403);
      expect((await call('unknown', countPath())).response.status).toBe(401);
      expect(
        (
          await call('manager', `${countPath()}/${fixture.planId}/post`, {
            ...fixture.post,
            expectedVersion: 99,
          })
        ).response.status,
      ).toBe(409);
      expect(await snapshot()).toEqual(before);
      result.scopeDenials = true;
      const fresh = await approvedPlan(8);
      const command = {
        operationId: randomUUID(),
        expectedVersion: fresh.version,
      };
      await request('manager', `${countPath()}/${fresh.id}/post`, command);
      const after = await snapshot();
      await request('manager', `${countPath()}/${fresh.id}/post`, command);
      expect(await snapshot()).toEqual(after);
      expect(
        after.stocks.find((row) => row.id === required(fixture.stocks[0]).id)
          ?.onHandQty,
      ).toBe(8);
      expect(
        after.movements.filter((row) => row.type === 'COUNT_ADJUST'),
      ).toHaveLength(2);
      for (const stock of after.stocks) {
        expect(
          after.movements
            .filter((row) => row.stockId === stock.id)
            .reduce((sum, row) => sum + row.onHandDelta, 0),
        ).toBe(stock.onHandQty);
        expect(
          after.movements
            .filter((row) => row.stockId === stock.id)
            .reduce((sum, row) => sum + row.reservedDelta, 0),
        ).toBe(stock.reservedQty);
      }
      result.httpReadWrite = true;
      result.finalOnHandQty = 8;
    }
    writeFileSync(
      file(`${phase}.json`),
      JSON.stringify(
        {
          ...result,
          boundaries: [
            'synthetic session authentication',
            'local HTTP object storage with checksum-bound bytes',
            'real Nest controllers/guards/services and restricted PostgreSQL RLS',
          ],
        },
        null,
        2,
      ),
    );
  }, 60000);
});
