import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@smartchain/db';
import type { OrderIntakeInput } from '../domain/order-intake.types';
import { OrderNormalizerService } from '../services/order-normalizer.service';
import { PrismaOrderIntakeRepository } from './prisma-order-intake.repository';

const enabled = [
  'ORDERS_TEST_OWNER_URL',
  'ORDERS_TEST_APP_URL',
  'ORDERS_TEST_WORKER_URL',
].every((name) => process.env[name]);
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
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const productId = randomUUID();
    const apiKeyId = randomUUID();
    const principal = { tenantId, apiKeyId };
    const province = `p-${randomUUID().slice(0, 8)}`;
    const ward = `w-${randomUUID().slice(0, 8)}`;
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
      repository = new PrismaOrderIntakeRepository(app);
      normalizer = new OrderNormalizerService(worker);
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
        await owner.product.deleteMany({ where: { tenantId } });
        await owner.tenant.deleteMany({
          where: { id: { in: [tenantId, otherTenantId] } },
        });
        await owner.adminDivision.deleteMany({ where: { code: ward } });
        await owner.adminDivision.deleteMany({ where: { code: province } });
      }
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });

    it('concurrent retries commit one order, its items, one idempotency record and one outbox event', async () => {
      const body = input();
      const key = randomUUID();
      const results = await Promise.all([
        repository.accept(principal, key, body),
        repository.accept(principal, key, body),
      ]);
      expect(results[0]).toEqual(results[1]);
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
      await new OrderNormalizerService(app).normalize({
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
  },
);
