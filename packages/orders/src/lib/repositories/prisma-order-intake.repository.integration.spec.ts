import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@orca/db';
import {
  CatalogModule,
  CatalogService,
  OrderLocationsService,
  OrderAddressDirectory,
} from '@orca/catalog';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import Redis from 'ioredis';
import type { OrderIntakeInput } from '../domain/order-intake.types';
import { OrderNormalizerService } from '../services/order-normalizer.service';
import { SellerOrdersService } from '../services/seller-orders.service';
import { OrderImportService } from '../services/order-import.service';
import { ChannelOrderEntryService } from '../services/channel-order-entry.service';
import { OrdersService } from '../services/orders.service';
import { Workbook } from 'exceljs';
import { plainToInstance } from 'class-transformer';
import { IngestOrderDto } from '../dto/ingest-order.dto';
import { FriendlyChannelOrderDto } from '../dto/friendly-channel-order.dto';
import { ORDER_IMPORT_COLUMNS } from '../domain/order-workbook';
import { friendlyOrderTemplate } from '../domain/friendly-order-workbook';
import { EXCEL_SHIP_POLICY_LABELS } from '../domain/excel-ship-policy-labels';
import { PrismaOrderIntakeRepository } from './prisma-order-intake.repository';
import { BillingFacade } from '../ports/billing-facade';

// A 50-order import and retry performs real transactions with restricted roles.
// Allow it to finish under the full Nx gate before later tests compare row counts.
jest.setTimeout(30000);

const enabled = [
  'ORDERS_TEST_OWNER_URL',
  'ORDERS_TEST_APP_URL',
  'ORDERS_TEST_WORKER_URL',
].every((name) => process.env[name]);

// SKU reads do not consume rate limits; avoid connecting CatalogModule to any external Redis.
@Global()
@Module({ providers: [{ provide: Redis, useValue: {} }], exports: [Redis] })
class CatalogRedisFixtureModule {}
function url(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test'))
    throw new Error(`${name} must use a dedicated *_test database`);
  return value;
}

(enabled ? describe : describe.skip)(
  'Order intake on PostgreSQL with restricted API/worker roles',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let worker: PrismaService;
    let repository: PrismaOrderIntakeRepository;
    let normalizer: OrderNormalizerService;
    let catalogModule: TestingModule;
    let catalog: CatalogService;
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const productId = randomUUID();
    const apiKeyId = randomUUID();
    const sellerUserId = randomUUID();
    const staffUserId = randomUUID();
    const otherUserId = randomUUID();
    const seller = {
      actorScope: 'TENANT',
      tenantId,
      sellerUserId,
      action: 'orders.create',
    } as const;
    const principal = { tenantId, apiKeyId };
    const province = `p-${randomUUID().slice(0, 8)}`;
    const ward = `w-${randomUUID().slice(0, 8)}`;
    // Keep real PostgreSQL/RLS assertions independent of public network availability.
    const directory = {
      get: jest.fn(async () => [
        {
          code: province,
          type: 'PROVINCE',
          name: 'Test province',
          parentCode: null,
        },
        { code: ward, type: 'WARD', name: 'Test ward', parentCode: province },
      ]),
    } as unknown as OrderAddressDirectory;
    const input = (): OrderIntakeInput => ({
      externalOrderCode: randomUUID(),
      sourceChannel: 'ERP',
      recipientName: 'Test receiver',
      recipientPhone: '0900000000',
      recipientAddress: 'Test address',
      toProvinceCode: province,
      toWardCode: ward,
      codAmount: '100000',
      declaredValue: '100000',
      customerShippingFee: '0',
      shippingFeePayer: 'SENDER',
      items: [{ productId, qty: 2, unitPrice: '50000' }],
    });

    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: url('ORDERS_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: url('ORDERS_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: url('ORDERS_TEST_WORKER_URL') } },
      });
      repository = new PrismaOrderIntakeRepository(app, new BillingFacade());
      normalizer = new OrderNormalizerService(worker, directory);
      // Fixture setup only: activation belongs to the contract/payment module.
      // All application assertions below run with triggers and FORCE RLS enabled.
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.tenant.createMany({
          data: [tenantId, otherTenantId].map((id) => ({
            id,
            name: 'Sprint 3 test seller',
            slug: id,
            status: 'ACTIVE',
            serviceStatus: 'ACTIVE',
          })),
        });
      });
      await owner.product.create({
        data: {
          id: productId,
          tenantId,
          sku: 'TEST-SKU',
          name: 'Test SKU',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '100000',
        },
      });
      for (const [id, sellerId, code] of [
        [sellerUserId, tenantId, 'SELLER_OWNER'],
        [staffUserId, tenantId, 'SELLER_STAFF'],
        [otherUserId, otherTenantId, 'SELLER_OWNER'],
      ] as const) {
        const role = await owner.role.upsert({
          where: { code },
          create: { code, name: code },
          update: {},
        });
        await owner.user.create({
          data: {
            id,
            tenantId: sellerId,
            email: `${id}@example.test`,
            fullName: 'Sprint 4 test',
            passwordHash: 'test-only',
          },
        });
        await owner.userRole.create({
          data: { userId: id, roleId: role.id, tenantId: sellerId },
        });
      }
      await owner.tenantApiKey.create({
        data: {
          id: apiKeyId,
          tenantId,
          name: 'Test integration',
          keyPrefix: randomUUID().replaceAll('-', '').slice(0, 16),
          keyHash: 'test-only',
          scopes: ['orders:write'],
        },
      });
      await owner.adminDivision.create({
        data: {
          code: province,
          type: 'PROVINCE',
          name: 'Test province',
          nameNormalized: 'test province',
        },
      });
      await owner.adminDivision.create({
        data: {
          code: ward,
          type: 'WARD',
          parentCode: province,
          name: 'Test ward',
          nameNormalized: 'test ward',
        },
      });
      catalogModule = await Test.createTestingModule({
        imports: [CatalogModule, CatalogRedisFixtureModule],
      })
        .overrideProvider(PrismaService)
        .useValue(app)
        .overrideProvider(OrderAddressDirectory)
        .useValue(directory)
        .compile();
      catalog = catalogModule.get(CatalogService);
    });
    afterAll(async () => {
      if (owner) {
        await owner.outboxEvent.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await owner.orderStatusHistory.deleteMany({ where: { tenantId } });
        await owner.orderItem.deleteMany({ where: { tenantId } });
        await owner.order.deleteMany({ where: { tenantId } });
        await owner.idempotencyKey.deleteMany({ where: { tenantId } });
        await owner.tenantApiKey.deleteMany({ where: { tenantId } });
        await owner.product.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await owner.userRole.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await owner.user.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await owner.tenant.deleteMany({
          where: { id: { in: [tenantId, otherTenantId] } },
        });
        await owner.adminDivision.deleteMany({ where: { code: ward } });
        await owner.adminDivision.deleteMany({ where: { code: province } });
      }
      await catalogModule?.close();
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });

    it('freezes direct collection and catalog allocation values, replays after catalog edits and protects Staff privacy', async () => {
      const body = plainToInstance(IngestOrderDto, {
        externalOrderCode: randomUUID(),
        sourceChannel: 'DIRECT_TEST',
        recipientName: 'Test',
        recipientPhone: '0900000000',
        recipientAddress: 'Test address',
        toProvinceCode: province,
        toWardCode: ward,
        collectionAmount: '220000',
        deliveryNote: 'Call before delivery',
        items: [{ productId, qty: 2 }],
      });
      const service = new OrdersService(repository);
      const key = randomUUID();
      const accepted = await service.ingest(seller, key, body);
      const stored = await owner.order.findUniqueOrThrow({
        where: { id: accepted.orderId },
        include: { items: true },
      });
      expect(stored.collectionMode).toBe('DIRECT');
      expect(stored.codAmount.toFixed(0)).toBe('220000');
      expect(stored.customerShippingFee.toFixed(0)).toBe('0');
      expect(stored.declaredValue.toFixed(0)).toBe('200000');
      expect(stored.items[0]?.unitPrice.toFixed(0)).toBe('100000');
      expect(stored.discountAmount).toBeNull();
      expect(stored.deliveryNote).toBe('Call before delivery');
      await owner.product.update({
        where: { id: productId },
        data: { declaredValue: '150000' },
      });
      try {
        expect(await service.ingest(seller, key, body)).toMatchObject({
          orderId: accepted.orderId,
          replayed: true,
        });
        await expect(
          service.ingest(seller, key, { ...body, collectionAmount: '230000' }),
        ).rejects.toMatchObject({ code: 'ORDERS.IDEMPOTENCY_CONFLICT' });
        const reader = new SellerOrdersService(app, directory);
        expect(
          await reader.detail(
            { ...seller, action: 'orders.read' },
            accepted.orderId,
            true,
          ),
        ).toMatchObject({
          collectionMode: 'DIRECT',
          codAmount: '220000',
          totalAmount: '200000',
        });
        const staff = await reader.detail(
          { ...seller, sellerUserId: staffUserId, action: 'orders.read' },
          accepted.orderId,
          false,
        );
        expect(staff).not.toHaveProperty('collectionMode');
        expect(staff).not.toHaveProperty('deliveryNote');
        expect(staff).not.toHaveProperty('codAmount');
        expect(staff.items[0]).not.toHaveProperty('unitPrice');
        await expect(
          owner.order.update({
            where: { id: accepted.orderId },
            data: { customerShippingFee: '20000' },
          }),
        ).rejects.toBeDefined();
      } finally {
        await owner.product.update({
          where: { id: productId },
          data: { declaredValue: '100000' },
        });
      }
    });

    it('previews and replays the default simplified workbook and accepts direct channel intake without sale prices', async () => {
      const service = new OrdersService(repository);
      const importer = new OrderImportService(
        service,
        catalog,
        catalogModule.get(OrderLocationsService),
      );
      const template = await importer.template(seller);
      const book = new Workbook();
      await book.xlsx.load(
        Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
      );
      const sheet = book.getWorksheet('Nhap don');
      if (!sheet) throw new Error('Expected direct collection template.');
      const code = `DIRECT-${randomUUID()}`;
      [
        code,
        'Test',
        '0900000000',
        'Test address',
        'Test province',
        'Test ward',
        'TEST-SKU',
        2,
        220000,
      ].forEach((value, index) => {
        sheet.getCell(2, index + 1).value = value;
      });
      const bytes = Buffer.from(await book.xlsx.writeBuffer());
      const before = await owner.order.count({ where: { tenantId } });
      expect(await importer.import(seller, bytes, true)).toMatchObject({
        ready: 1,
        rejected: 0,
      });
      expect(await owner.order.count({ where: { tenantId } })).toBe(before);
      const result = await importer.import(seller, bytes);
      expect(result).toMatchObject({ accepted: 1, rejected: 0 });
      expect(await importer.import(seller, bytes)).toMatchObject({
        items: [{ existing: true, orderId: result.items[0]?.orderId }],
      });
      const stored = await owner.order.findUniqueOrThrow({
        where: { id: result.items[0]?.orderId },
      });
      expect(stored.collectionMode).toBe('DIRECT');
      expect(stored.codAmount.toFixed(0)).toBe('220000');
      expect(stored.declaredValue.toFixed(0)).toBe('200000');
      const channel = new ChannelOrderEntryService(
        catalogModule.get(OrderLocationsService),
        service,
      );
      const body = plainToInstance(FriendlyChannelOrderDto, {
        externalOrderCode: randomUUID(),
        sourceChannel: 'DIRECT_TEST',
        recipientName: 'Test',
        recipientPhone: '0900000000',
        recipientAddress: 'Test address',
        provinceName: 'Test province',
        wardName: 'Test ward',
        collectionAmount: '0',
        items: [{ sku: 'TEST-SKU', qty: 1 }],
      });
      const accepted = await channel.create(principal, randomUUID(), body);
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: accepted.orderId },
          })
        ).codAmount.toFixed(0),
      ).toBe('0');
    });

    it('freezes product identity and rejects snapshot mutation after catalog edits', async () => {
      const accepted = await repository.accept(seller, randomUUID(), input());
      const reader = new SellerOrdersService(app, directory);
      await owner.product.update({
        where: { id: productId },
        data: { sku: 'RENAMED-SKU', name: 'Renamed product' },
      });
      try {
        const detail = await reader.detail(
          { ...seller, action: 'orders.read' },
          accepted.orderId,
          true,
        );
        expect(detail.items).toEqual([
          expect.objectContaining({
            sku: 'TEST-SKU',
            productName: 'Test SKU',
            identitySource: 'SNAPSHOT',
          }),
        ]);
        await expect(
          owner.orderItem.updateMany({
            where: { orderId: accepted.orderId },
            data: { skuSnapshot: 'TAMPERED' },
          }),
        ).rejects.toThrow();
        expect(
          await owner.orderItem.findFirst({
            where: { orderId: accepted.orderId },
          }),
        ).toMatchObject({
          skuSnapshot: 'TEST-SKU',
          productNameSnapshot: 'Test SKU',
        });
      } finally {
        await owner.product.update({
          where: { id: productId },
          data: { sku: 'TEST-SKU', name: 'Test SKU' },
        });
      }
    });

    it('Owner manual retries commit once; Staff, cross-seller and revoked principals cannot create/read outside scope', async () => {
      const body = input();
      const key = randomUUID();
      const results = await Promise.all([
        repository.accept(seller, key, body),
        repository.accept(seller, key, body),
      ]);
      expect(results[0]?.orderId).toBe(results[1]?.orderId);
      expect(results.filter((result) => result.replayed)).toHaveLength(1);
      const reader = new SellerOrdersService(app, directory);
      const id = results[0]?.orderId;
      if (!id) throw new Error('Expected acceptance reference');
      const own = await reader.detail(
        { ...seller, action: 'orders.read' },
        id,
        true,
      );
      expect(own).toMatchObject({
        codAmount: '100000',
        recipientPhone: '0900000000',
        statusHistory: [{ toStatus: 'RECEIVED' }],
      });
      const staff = {
        ...seller,
        sellerUserId: staffUserId,
        action: 'orders.read',
      } as const;
      const safe = await reader.detail(staff, id, false);
      expect(safe).not.toHaveProperty('codAmount');
      expect(safe).not.toHaveProperty('recipientPhone');
      expect(safe.items[0]).not.toHaveProperty('unitPrice');
      await expect(
        repository.accept(
          { ...seller, sellerUserId: staffUserId },
          randomUUID(),
          input(),
        ),
      ).rejects.toBeDefined();
      await expect(
        reader.detail({ ...staff, tenantId: otherTenantId }, id, false),
      ).rejects.toMatchObject({ code: 'ORDERS.NOT_FOUND' });
      await expect(
        reader.detail(
          {
            ...seller,
            tenantId: otherTenantId,
            sellerUserId: otherUserId,
            action: 'orders.read',
          },
          id,
          true,
        ),
      ).rejects.toMatchObject({ code: 'ORDERS.NOT_FOUND' });
      await owner.user.update({
        where: { id: staffUserId },
        data: { status: 'LOCKED' },
      });
      await expect(reader.detail(staff, id, false)).rejects.toMatchObject({
        code: 'ORDERS.NOT_FOUND',
      });
      await owner.user.update({
        where: { id: staffUserId },
        data: { status: 'ACTIVE' },
      });
    });

    it('imports 50 durable orders, lists all with filters and reimports without duplicates or extra outbox records', async () => {
      const book = new Workbook();
      const sheet = book.addWorksheet('Orders');
      sheet.addRow([...ORDER_IMPORT_COLUMNS]);
      for (let index = 0; index < 50; index++) {
        const body = input();
        const row = {
          ...body,
          rowId: `sprint4-${index}`,
          externalOrderCode: `sprint4-${index}`,
          sourceChannel: 'EXCEL-50',
          items: JSON.stringify([
            { sku: 'TEST-SKU', qty: 2, unitPrice: '50000' },
          ]),
        };
        sheet.addRow(ORDER_IMPORT_COLUMNS.map((name) => row[name]));
      }
      const bytes = Buffer.from(await book.xlsx.writeBuffer());
      const importer = new OrderImportService(
        new OrdersService(repository),
        catalog,
        catalogModule.get(OrderLocationsService),
      );
      const first = await importer.import(seller, bytes);
      expect(first).toMatchObject({ accepted: 50, rejected: 0 });
      expect(await importer.import(seller, bytes)).toEqual({
        ...first,
        items: first.items.map((row) => ({ ...row, existing: true })),
      });
      expect(await importer.import(seller, bytes, true)).toMatchObject({
        ready: 0,
        accepted: 50,
        rejected: 0,
      });
      const reader = new SellerOrdersService(app, directory);
      const page = await reader.list(
        { ...seller, action: 'orders.read' },
        { limit: 50, channel: 'EXCEL-50', status: 'RECEIVED' },
        true,
      );
      expect(page.items).toHaveLength(50);
      expect(page.pagination.hasNext).toBe(false);
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: { in: first.items.map((row) => row.orderId ?? '') },
            type: 'order.received',
          },
        }),
      ).toBe(50);
      await expect(
        reader.list(
          { ...seller, action: 'orders.read' },
          { limit: 50, cursor: randomUUID() },
          true,
        ),
      ).rejects.toMatchObject({ code: 'ORDERS.INVALID_CURSOR' });
    });

    it('friendly template previews without writes and confirms one atomic order with stable retries', async () => {
      const importer = new OrderImportService(
        new OrdersService(repository),
        catalog,
        catalogModule.get(OrderLocationsService),
      );
      const template = await friendlyOrderTemplate({
        products: await catalog.orderTemplateProducts(seller),
        locations: await catalogModule.get(OrderLocationsService).list(seller),
      });
      const book = new Workbook();
      await book.xlsx.load(
        Uint8Array.from(Buffer.from(template.contentBase64, 'base64')).buffer,
      );
      const sheet = book.getWorksheet('Don hang')!;
      const code = `UX-${randomUUID()}`;
      const cells = [
        code,
        'Khách thử',
        '0900000001',
        '12 Đường thử',
        'Test province',
        'Test ward',
        'TEST-SKU — Test SKU',
        2,
        50000,
        10000,
        20000,
        30000,
        10000,
        'Khách trả phí giao hàng',
        '',
        '',
      ];
      cells.forEach((value, index) => {
        sheet.getCell(2, index + 1).value = value;
      });
      const bytes = Buffer.from(await book.xlsx.writeBuffer());
      const count = await owner.order.count({ where: { tenantId } });
      expect(await importer.import(seller, bytes, true)).toMatchObject({
        accepted: 0,
        rejected: 0,
        ready: 1,
        items: [{ status: 'READY', externalOrderCode: code }],
      });
      expect(await owner.order.count({ where: { tenantId } })).toBe(count);
      const result = await importer.import(seller, bytes);
      expect(result).toMatchObject({ accepted: 1, rejected: 0 });
      expect(await importer.import(seller, bytes)).toEqual({
        ...result,
        items: result.items.map((row) => ({ ...row, existing: true })),
      });
      const reader = new SellerOrdersService(app, directory);
      const detail = await reader.detail(
        { ...seller, action: 'orders.read' },
        result.items[0]!.orderId!,
        true,
      );
      expect(detail).toMatchObject({
        provinceName: 'Test province',
        wardName: 'Test ward',
        declaredValue: '100000',
        codAmount: '70000',
        customerShippingFee: '20000',
        paymentBreakdown: {
          discountAmount: '10000',
          goodsPaidAmount: '20000',
          shippingChargeAmount: '30000',
          shippingPaidAmount: '10000',
        },
        items: [{ sku: 'TEST-SKU', productName: 'Test SKU', qty: 2 }],
      });
      const found = await reader.list(
        { ...seller, action: 'orders.read' },
        { limit: 50, q: code },
        true,
      );
      expect(found.items).toHaveLength(1);
      await expect(
        importer.template({ ...seller, sellerUserId: staffUserId }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    });

    it('persists and replays an Excel carrier-quote policy and redacts its money to staff', async () => {
      const importer = new OrderImportService(
        new OrdersService(repository),
        catalog,
        catalogModule.get(OrderLocationsService),
      );
      const file = await importer.template(seller, false, true);
      const book = new Workbook();
      await book.xlsx.load(
        Uint8Array.from(Buffer.from(file.contentBase64, 'base64')).buffer,
      );
      const sheet = book.getWorksheet('Don hang')!;
      const code = `AUTO-${randomUUID()}`;
      const cells = [
        code,
        'Khách thử',
        '0900000001',
        '12 Đường thử',
        'Test province',
        'Test ward',
        'TEST-SKU',
        2,
        120000,
        10000,
        30000,
        null,
        EXCEL_SHIP_POLICY_LABELS.CUSTOMER_CARRIER_QUOTE,
      ];
      cells.forEach((value, index) => {
        sheet.getCell(2, index + 1).value = value;
      });
      const bytes = Buffer.from(await book.xlsx.writeBuffer());
      expect(await importer.import(seller, bytes, true)).toMatchObject({
        ready: 1,
        items: [
          {
            externalOrderCode: code,
            goodsDueVnd: '200000',
            finalOrderCodVnd: null,
          },
        ],
      });
      expect(
        await owner.order.count({
          where: { tenantId, externalOrderCode: code },
        }),
      ).toBe(0);

      const result = await importer.import(seller, bytes);
      const id = result.items[0]?.orderId;
      if (!id) throw new Error('Expected accepted Excel order');
      expect(
        await owner.order.findUnique({
          where: { id },
          select: {
            excelShipPolicy: true,
            shippingChargeAmount: true,
            shippingPaidAmount: true,
          },
        }),
      ).toEqual({
        excelShipPolicy: 'CUSTOMER_CARRIER_QUOTE',
        shippingChargeAmount: null,
        shippingPaidAmount: null,
      });
      expect(await importer.import(seller, bytes)).toMatchObject({
        items: [{ orderId: id, existing: true }],
      });
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: id, type: 'order.received' },
        }),
      ).toBe(1);
      sheet.getCell('M2').value = EXCEL_SHIP_POLICY_LABELS.CUSTOMER_FIXED;
      sheet.getCell('L2').value = 0;
      const changed = Buffer.from(await book.xlsx.writeBuffer());
      expect(await importer.import(seller, changed, true)).toMatchObject({
        items: [{ status: 'REJECTED', code: 'ORDERS.IDEMPOTENCY_CONFLICT' }],
      });

      const reader = new SellerOrdersService(app, directory);
      const ownerRead = { ...seller, action: 'orders.read' } as const;
      const detail = await reader.detail(ownerRead, id, true);
      expect(detail).toMatchObject({
        excelShipPolicy: { mode: 'CUSTOMER_CARRIER_QUOTE' },
        paymentBreakdown: {
          discountAmount: '10000',
          goodsPaidAmount: '30000',
          shippingChargeAmount: null,
          shippingPaidAmount: null,
        },
        autoCod: {
          state: 'PENDING',
          goodsDueVnd: '200000',
          parcelCount: null,
          fixedCodSubtotalVnd: '0',
          finalOrderCodVnd: null,
        },
      });
      expect(
        (await reader.list(ownerRead, { limit: 10, q: code }, true)).items[0],
      ).toMatchObject({ autoCod: detail.autoCod });
      const staff = { ...ownerRead, sellerUserId: staffUserId };
      for (const view of [
        await reader.detail(staff, id, false),
        (await reader.list(staff, { limit: 10, q: code }, false)).items[0],
      ]) {
        expect(view).not.toHaveProperty('excelShipPolicy');
        expect(view).not.toHaveProperty('paymentBreakdown');
        expect(view).not.toHaveProperty('autoCod');
      }
      await expect(
        reader.detail(
          { ...ownerRead, tenantId: otherTenantId, sellerUserId: otherUserId },
          id,
          true,
        ),
      ).rejects.toMatchObject({ code: 'ORDERS.NOT_FOUND' });
    });

    it('friendly channel metadata and SKU intake require the active seller key and reuse durable acceptance', async () => {
      const directory = catalogModule.get(OrderLocationsService);
      const entry = new ChannelOrderEntryService(
        directory,
        new OrdersService(repository),
      );
      const options = await entry.options(principal);
      expect(options.products).toContainEqual({
        id: productId,
        sku: 'TEST-SKU',
        name: 'Test SKU',
      });
      expect(
        options.products.every(
          (product) => Object.keys(product).sort().join(',') === 'id,name,sku',
        ),
      ).toBe(true);
      await expect(
        entry.options({ ...principal, tenantId: otherTenantId }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      const {
        toProvinceCode: ignoredProvince,
        toWardCode: ignoredWard,
        ...body
      } = input();
      void ignoredProvince;
      void ignoredWard;
      const payload = {
        ...body,
        externalOrderCode: undefined,
        provinceName: 'Test province',
        wardName: 'Test ward',
        items: [{ sku: 'TEST-SKU', qty: 2, unitPrice: '50000' }],
      };
      const key = randomUUID();
      const accepted = await entry.create(principal, key, payload);
      expect(await entry.create(principal, key, payload)).toEqual({
        ...accepted,
        replayed: true,
      });
      expect(
        await owner.orderItem.findMany({
          where: { orderId: accepted.orderId },
          select: { productId: true },
        }),
      ).toEqual([{ productId }]);
      await owner.tenantApiKey.update({
        where: { id: apiKeyId },
        data: { revokedAt: new Date() },
      });
      try {
        await expect(entry.options(principal)).rejects.toMatchObject({
          code: 'AUTH.FORBIDDEN',
        });
      } finally {
        await owner.tenantApiKey.update({
          where: { id: apiKeyId },
          data: { revokedAt: null },
        });
      }
    });

    it('resolves SKU codes within the authenticated seller and rejects unknown, foreign and inactive SKUs', async () => {
      const otherProductId = randomUUID();
      await owner.product.create({
        data: {
          id: otherProductId,
          tenantId: otherTenantId,
          sku: 'FOREIGN-SKU',
          name: 'Foreign product',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '0',
        },
      });
      const importer = new OrderImportService(
        new OrdersService(repository),
        catalog,
        catalogModule.get(OrderLocationsService),
      );
      const makeFile = async (sku: string, ref: string): Promise<Buffer> => {
        const book = new Workbook();
        const sheet = book.addWorksheet('Orders');
        sheet.addRow([...ORDER_IMPORT_COLUMNS]);
        const row = {
          ...input(),
          rowId: ref,
          externalOrderCode: ref,
          items: JSON.stringify([{ sku, qty: 1, unitPrice: '0' }]),
        };
        sheet.addRow(ORDER_IMPORT_COLUMNS.map((key) => row[key]));
        return Buffer.from(await book.xlsx.writeBuffer());
      };
      for (const sku of ['FOREIGN-SKU', 'MISSING-SKU']) {
        expect(
          await importer.import(seller, await makeFile(sku, randomUUID())),
        ).toMatchObject({
          accepted: 0,
          rejected: 1,
          items: [{ code: 'ORDERS.INVALID_PRODUCT', fields: ['items'] }],
        });
      }
      await expect(
        catalog.resolveOrderSkus({ ...seller, tenantId: otherTenantId }, [
          'FOREIGN-SKU',
        ]),
      ).rejects.toMatchObject({ code: 'AUTH.RESOURCE_NOT_FOUND' });
      const savedFile = await makeFile('TEST-SKU', randomUUID());
      const first = await importer.import(seller, savedFile);
      expect(first.accepted).toBe(1);
      // Fixture-only lifecycle change; application requests keep all triggers enabled.
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.product.update({
          where: { id: productId },
          data: { isActive: false },
        });
      });
      try {
        expect(await importer.import(seller, savedFile)).toEqual({
          ...first,
          items: first.items.map((row) => ({ ...row, existing: true })),
        });
        expect(
          await importer.import(
            seller,
            await makeFile('TEST-SKU', randomUUID()),
          ),
        ).toMatchObject({
          accepted: 0,
          rejected: 1,
          items: [{ code: 'ORDERS.INVALID_PRODUCT' }],
        });
      } finally {
        await owner.product.update({
          where: { id: productId },
          data: { isActive: true },
        });
        await owner.product.delete({ where: { id: otherProductId } });
      }
    });

    it('concurrent retries commit one order, its items, one idempotency record and one outbox event', async () => {
      const body = input();
      const key = randomUUID();
      const results = await Promise.all([
        repository.accept(principal, key, body),
        repository.accept(principal, key, body),
      ]);
      expect(results[0]?.orderId).toBe(results[1]?.orderId);
      expect(results.filter((result) => result.replayed)).toHaveLength(1);
      expect(
        await owner.order.count({
          where: { tenantId, externalOrderCode: body.externalOrderCode },
        }),
      ).toBe(1);
      expect(
        await owner.orderItem.count({ where: { orderId: results[0].orderId } }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: results[0].orderId, type: 'order.received' },
        }),
      ).toBe(1);
      expect(
        await owner.idempotencyKey.count({ where: { tenantId, key } }),
      ).toBe(1);
      await expect(
        repository.accept(principal, key, { ...body, codAmount: '0' }),
      ).rejects.toMatchObject({ code: 'ORDERS.IDEMPOTENCY_CONFLICT' });
      expect(
        await owner.order.count({
          where: { tenantId, externalOrderCode: body.externalOrderCode },
        }),
      ).toBe(1);
      await expect(
        repository.accept(principal, randomUUID(), body),
      ).rejects.toMatchObject({ code: 'ORDERS.DUPLICATE_EXTERNAL_CODE' });
    });
    it('rejects a product owned by another seller without persisting acceptance', async () => {
      const body = {
        ...input(),
        items: [{ productId: randomUUID(), qty: 1, unitPrice: '0' }],
      };
      await expect(
        repository.accept(principal, randomUUID(), body),
      ).rejects.toMatchObject({ code: 'ORDERS.INVALID_PRODUCT' });
      expect(
        await owner.order.count({
          where: { externalOrderCode: body.externalOrderCode },
        }),
      ).toBe(0);
    });
    it('refuses a forged tenant context and a revoked integration key under RLS', async () => {
      await expect(
        repository.accept(
          { ...principal, tenantId: otherTenantId },
          randomUUID(),
          input(),
        ),
      ).rejects.toBeDefined();
      await owner.tenantApiKey.update({
        where: { id: apiKeyId },
        data: { status: 'REVOKED', revokedAt: new Date() },
      });
      await expect(
        repository.accept(principal, randomUUID(), input()),
      ).rejects.toBeDefined();
      await owner.tenantApiKey.update({
        where: { id: apiKeyId },
        data: { status: 'ACTIVE', revokedAt: null },
      });
    });
    it('normalizes two levels once; duplicate jobs and forged tenant IDs do not change another order', async () => {
      const accepted = await repository.accept(
        principal,
        randomUUID(),
        input(),
      );
      const job = {
        tenantId,
        orderId: accepted.orderId,
        eventId: randomUUID(),
      };
      await normalizer.normalize({ ...job, tenantId: otherTenantId });
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: accepted.orderId },
          })
        ).status,
      ).toBe('RECEIVED');
      await Promise.all([normalizer.normalize(job), normalizer.normalize(job)]);
      expect(
        await owner.order.findUniqueOrThrow({
          where: { id: accepted.orderId },
        }),
      ).toMatchObject({
        status: 'VALIDATED',
        toDistrictCode: null,
        version: 2,
      });
      expect(
        await owner.orderStatusHistory.count({
          where: { orderId: accepted.orderId },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: accepted.orderId, type: 'order.validated' },
        }),
      ).toBe(1);
    });
    it('marks an unknown address FAILED with VALIDATION_FAILED instead of guessing a ward', async () => {
      const accepted = await repository.accept(principal, randomUUID(), {
        ...input(),
        toWardCode: 'unknown',
      });
      await normalizer.normalize({
        tenantId,
        orderId: accepted.orderId,
        eventId: randomUUID(),
      });
      expect(
        await owner.order.findUniqueOrThrow({
          where: { id: accepted.orderId },
        }),
      ).toMatchObject({
        status: 'FAILED',
        holdReason: 'VALIDATION_FAILED',
        addressNormalizedAt: null,
      });
    });
    it('prevents the API role from impersonating the normalization worker', async () => {
      const accepted = await repository.accept(
        principal,
        randomUUID(),
        input(),
      );
      await new OrderNormalizerService(app, directory).normalize({
        tenantId,
        orderId: accepted.orderId,
        eventId: randomUUID(),
      });
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: accepted.orderId },
          })
        ).status,
      ).toBe('RECEIVED');
    });
    it('persists explicit financial snapshots under RLS, rejects inconsistent SQL writes and keeps legacy unknown', async () => {
      const service = new OrdersService(repository);
      const paymentBreakdown = {
        discountAmount: '10000',
        goodsPaidAmount: '20000',
        shippingChargeAmount: '30000',
        shippingPaidAmount: '10000',
      };
      const order = {
        ...input(),
        codAmount: '70000',
        customerShippingFee: '20000',
        shippingFeePayer: 'RECIPIENT' as const,
        paymentBreakdown,
      };
      const key = randomUUID();
      const accepted = await service.ingest(seller, key, order);
      expect(await service.ingest(seller, key, order)).toEqual({
        ...accepted,
        replayed: true,
      });
      const reader = new SellerOrdersService(app, directory);
      expect(
        await reader.detail(
          { ...seller, action: 'orders.read' },
          accepted.orderId,
          true,
        ),
      ).toMatchObject({
        codAmount: '70000',
        customerShippingFee: '20000',
        totalAmount: '100000',
        paymentBreakdown,
      });
      const staff = await reader.detail(
        { ...seller, sellerUserId: staffUserId, action: 'orders.read' },
        accepted.orderId,
        false,
      );
      expect(staff).not.toHaveProperty('paymentBreakdown');
      await expect(
        service.ingest(seller, key, {
          ...order,
          paymentBreakdown: {
            ...paymentBreakdown,
            discountAmount: '9999',
            goodsPaidAmount: '20001',
          },
        }),
      ).rejects.toMatchObject({ code: 'ORDERS.IDEMPOTENCY_CONFLICT' });
      await expect(
        service.ingest(seller, randomUUID(), { ...order, codAmount: '69999' }),
      ).rejects.toMatchObject({ code: 'ORDERS.INVALID_PAYMENT_BREAKDOWN' });
      await expect(
        owner.order.update({
          where: { id: accepted.orderId },
          data: { goodsPaidAmount: '999999' },
        }),
      ).rejects.toThrow();
      const legacy = await service.ingest(seller, randomUUID(), input());
      expect(
        (
          await reader.detail(
            { ...seller, action: 'orders.read' },
            legacy.orderId,
            true,
          )
        ).paymentBreakdown,
      ).toBeNull();
    });
  },
);
