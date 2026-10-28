import { createHash } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

export interface PackedFixtureInput {
  databaseUrl: string;
  nodeEnv: string;
  enabled: string;
  warehouseId: string;
  packedByPlatformUserId: string;
  carrierAccountId: string;
  namespace?: string;
}

export function validateFixtureTarget(input: PackedFixtureInput): void {
  const url = new URL(input.databaseUrl);
  if (
    !['test', 'development'].includes(input.nodeEnv) ||
    input.enabled !== '1' ||
    !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname) ||
    !/^\/(?:orca_[a-z0-9_]+_test|orca_test|orca_demo)$/.test(url.pathname) ||
    !/^[a-z0-9-]{1,30}$/.test(input.namespace ?? 'p5-packed-v1')
  ) {
    throw new Error('PACKED_FIXTURE.UNSAFE_TARGET');
  }
}

export function fixtureId(namespace: string, key: string): string {
  const bytes = createHash('sha256')
    .update(`${namespace}:${key}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Test/demo evidence only. Does not reserve stock, book a carrier or post finance. */
export async function seedPackedFixture(
  input: PackedFixtureInput,
  cleanup = false,
) {
  validateFixtureTarget(input);
  const namespace = input.namespace ?? 'p5-packed-v1';
  const id = (key: string) => fixtureId(namespace, key);
  const db = new PrismaClient({ datasourceUrl: input.databaseUrl });
  try {
    return await db.$transaction(
      async (tx) => {
        // Serialize reruns of the same fixture across processes.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${namespace}, 0))`;
        const tenantId = id('seller');
        const orderIds = ['single', 'split', 'invalid-no-packing'].map((key) =>
          id(`order-${key}`),
        );
        if (cleanup) {
          const orders = await tx.order.findMany({
            where: { id: { in: orderIds }, tenantId },
            select: { id: true },
          });
          if (
            orders.length &&
            (await tx.shipment.count({
              where: {
                fulfillmentOrder: {
                  parentOrderId: { in: orders.map((row) => row.id) },
                },
              },
            }))
          )
            throw new Error('PACKED_FIXTURE.BOOKING_HISTORY_EXISTS');
          if (
            await tx.packingRecord.count({
              where: {
                tenantId,
                orcaFulfillmentOrder: { parentOrderId: { in: orderIds } },
                packedAt: { not: null },
              },
            })
          )
            throw new Error('PACKED_FIXTURE.PACKING_EVIDENCE_EXISTS');
          await tx.packingRecord.deleteMany({
            where: {
              tenantId,
              orcaFulfillmentOrder: { parentOrderId: { in: orderIds } },
            },
          });
          await tx.fulfillmentOrderItem.deleteMany({
            where: {
              tenantId,
              fulfillmentOrder: { parentOrderId: { in: orderIds } },
            },
          });
          await tx.fulfillmentOrder.deleteMany({
            where: { tenantId, parentOrderId: { in: orderIds } },
          });
          await tx.orderItem.deleteMany({
            where: { tenantId, orderId: { in: orderIds } },
          });
          await tx.order.deleteMany({
            where: { tenantId, id: { in: orderIds } },
          });
          await tx.product.deleteMany({
            where: { id: id('product'), tenantId },
          });
          await tx.tenant.deleteMany({
            where: { id: tenantId, slug: namespace },
          });
          return { tenantId, orderIds, cleanup: true };
        }
        const warehouse = await tx.warehouse.findFirst({
          where: {
            id: input.warehouseId,
            ownershipScope: 'PLATFORM',
            tenantId: null,
            deletedAt: null,
            status: 'ACTIVE',
          },
        });
        const packer = await tx.platformUser.findFirst({
          where: {
            id: input.packedByPlatformUserId,
            status: 'ACTIVE',
            deletedAt: null,
            warehouseAssignments: {
              some: { warehouseId: input.warehouseId, revokedAt: null },
            },
            roleGrants: {
              some: {
                revokedAt: null,
                role: {
                  code: { in: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'] },
                  deletedAt: null,
                },
              },
            },
          },
        });
        const account = await tx.carrierAccount.findFirst({
          where: {
            id: input.carrierAccountId,
            warehouseId: input.warehouseId,
            status: 'CONNECTED',
            environment: 'SANDBOX',
          },
        });
        if (!warehouse || !packer || !account)
          throw new Error('PACKED_FIXTURE.INVALID_PLATFORM_REFERENCES');
        const service = await tx.carrierService.findFirst({
          where: {
            carrierId: account.carrierId,
            isActive: true,
            deletedAt: null,
          },
          orderBy: { id: 'asc' },
        });
        if (!service)
          throw new Error('PACKED_FIXTURE.CARRIER_SERVICE_REQUIRED');
        await tx.tenant.upsert({
          where: { id: tenantId },
          create: {
            id: tenantId,
            name: 'Synthetic packed order seller',
            slug: namespace,
          },
          update: {},
        });
        await tx.product.upsert({
          where: { id: id('product') },
          create: {
            id: id('product'),
            tenantId,
            sku: 'PACKED-FIXTURE',
            name: 'Synthetic fixture SKU',
            weightG: 500,
            lengthCm: 20,
            widthCm: 10,
            heightCm: 5,
            declaredValue: 10001,
          },
          update: {},
        });
        const children: string[] = [];
        for (const kind of ['single', 'split', 'invalid-no-packing'] as const) {
          const count = kind === 'split' ? 3 : 1;
          const orderId = id(`order-${kind}`),
            itemId = id(`order-item-${kind}`);
          await tx.order.upsert({
            where: { id: orderId },
            create: {
              id: orderId,
              tenantId,
              externalOrderCode: `${namespace}-${kind}`,
              sourceChannel: 'TEST_FIXTURE',
              recipientName: 'Synthetic Recipient',
              recipientPhone: '0000000000',
              recipientAddress: 'Synthetic Address',
              toProvinceCode: '01',
              toWardCode: '00004',
              declaredValue: count * 10001,
              codAmount: 101,
              totalAmount: count * 10001,
              shippingFeePayer: 'SENDER',
              customerShippingFee: 0,
            },
            update: {},
          });
          await tx.orderItem.upsert({
            where: { id: itemId },
            create: {
              id: itemId,
              tenantId,
              orderId,
              productId: id('product'),
              qty: count,
              unitPrice: 10001,
            },
            update: {},
          });
          const cod = kind === 'split' ? [33, 33, 35] : [101];
          for (let i = 0; i < count; i++) {
            const childId = id(`child-${kind}-${i}`);
            children.push(childId);
            await tx.fulfillmentOrder.upsert({
              where: { id: childId },
              create: {
                id: childId,
                tenantId,
                parentOrderId: orderId,
                warehouseId: warehouse.id,
                sequenceNo: i + 1,
                codAmount: cod[i]!,
                chargeableWeightG: 500,
                status: 'PACKED',
                packedAt: new Date('2026-10-07T00:00:00Z'),
              },
              update: {},
            });
            await tx.fulfillmentOrderItem.upsert({
              where: { id: id(`child-item-${kind}-${i}`) },
              create: {
                id: id(`child-item-${kind}-${i}`),
                tenantId,
                fulfillmentOrderId: childId,
                productId: id('product'),
                parentOrderItemId: itemId,
                warehouseId: warehouse.id,
                qty: 1,
              },
              update: {},
            });
            if (kind !== 'invalid-no-packing')
              await tx.packingRecord.upsert({
                where: { fulfillmentOrderId: childId },
                create: {
                  id: id(`packing-${kind}-${i}`),
                  tenantId,
                  fulfillmentOrderId: childId,
                  warehouseId: warehouse.id,
                  packedByPlatformUserId: packer.id,
                  actualWeightG: 500,
                  actualLengthCm: new Prisma.Decimal('20.00'),
                  actualWidthCm: new Prisma.Decimal('10.00'),
                  actualHeightCm: new Prisma.Decimal('5.00'),
                  contentVerifiedAt: new Date('2026-10-07T00:00:00Z'),
                  packedAt: new Date('2026-10-07T00:00:00Z'),
                  evidenceKey: `${namespace}/synthetic-only/${kind}-${i}`,
                },
                update: {},
              });
          }
        }
        return {
          tenantId,
          orderIds,
          fulfillmentOrderIds: children,
          carrierAccountId: account.id,
          carrierId: account.carrierId,
          serviceId: service.id,
          warehouseId: warehouse.id,
          cleanup: false,
        };
      },
      { timeout: 30000 },
    );
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) {
  const required = (key: string) => {
    const value = process.env[key];
    if (!value) throw new Error(`PACKED_FIXTURE.MISSING_${key}`);
    return value;
  };
  void Promise.resolve()
    .then(() =>
      seedPackedFixture(
        {
          databaseUrl: required('PACKED_FIXTURE_DATABASE_URL'),
          nodeEnv: required('NODE_ENV'),
          enabled: required('ALLOW_PACKED_FIXTURE'),
          warehouseId: required('PACKED_FIXTURE_WAREHOUSE_ID'),
          packedByPlatformUserId: required('PACKED_FIXTURE_PACKER_ID'),
          carrierAccountId: required('PACKED_FIXTURE_CARRIER_ACCOUNT_ID'),
          namespace: process.env['PACKED_FIXTURE_NAMESPACE'],
        },
        process.argv.includes('--cleanup'),
      ),
    )
    .then((result) => console.log(JSON.stringify(result)))
    .catch(() => {
      console.error(
        'PACKED_FIXTURE.FAILED: check explicit test target and platform references.',
      );
      process.exitCode = 1;
    });
}
