import { randomBytes, randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService, publishOutboxEvent } from '@orca/db';
import {
  CarrierAccountService,
  CarrierPingService,
  CatalogClock,
  CredentialCrypto,
  CarrierEndpointResolver,
  PrismaCarrierAccountRepository,
} from '@orca/catalog';
// Test-only operational fixture; it is never imported by the API runtime.
// eslint-disable-next-line @nx/enforce-module-boundaries
import {
  seedPackedFixture,
  validateFixtureTarget,
  type PackedFixtureInput,
} from '../../../../../scripts/seed-packed-order-fixture';

const integration =
  process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL']
    ? describe
    : describe.skip;
jest.setTimeout(30000);
integration('Shipping constraints / PACKED fixture', () => {
  let owner: PrismaClient, app: PrismaService;
  const warehouseId = randomUUID(),
    otherWarehouseId = randomUUID(),
    actorId = randomUUID();
  let fixture: Awaited<ReturnType<typeof seedPackedFixture>>;
  let input: PackedFixtureInput;
  let otherAccountId: string, serviceId: string, carrierId: string;
  const namespace = `shipping-${randomUUID().slice(0, 8)}`;
  const shipment = (
    childId: string,
    overrides: Partial<Prisma.ShipmentUncheckedCreateInput> = {},
  ): Prisma.ShipmentUncheckedCreateInput => {
    if (!('carrierAccountId' in fixture)) throw new Error('Seed required');
    return {
      id: randomUUID(),
      tenantId: fixture.tenantId,
      fulfillmentOrderId: childId,
      carrierId,
      serviceId,
      carrierAccountId: fixture.carrierAccountId,
      warehouseId,
      chargeableWeightG: 500,
      shippingFee: new Prisma.Decimal('10001.25'),
      purchaseExpectedFeeVnd: new Prisma.Decimal('9007199254740993'),
      sellerFreightSnapshotVnd: new Prisma.Decimal('10001'),
      status: 'SHIPPING_TEST_CREATED',
      bookingState: 'UNKNOWN',
      bookingRef: randomUUID(),
      ...overrides,
    };
  };
  beforeAll(async () => {
    const url = process.env['AUTH_TEST_OWNER_URL']!;
    if (!new URL(url).pathname.endsWith('_test'))
      throw new Error('Dedicated test database required');
    owner = new PrismaClient({ datasourceUrl: url });
    app = new PrismaService({
      datasourceUrl: process.env['AUTH_TEST_APP_URL'],
    });
    await owner.platformUser.create({
      data: {
        id: actorId,
        email: `${actorId}@example.test`,
        fullName: 'Shipping test actor',
        passwordHash: 'test-only',
      },
    });
    for (const code of ['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_STAFF']) {
      const role = await owner.role.upsert({
        where: { code },
        create: { code, name: code },
        update: {},
      });
      await owner.platformUserRole.create({
        data: { platformUserId: actorId, roleId: role.id },
      });
    }
    await owner.warehouse.createMany({
      data: [warehouseId, otherWarehouseId].map((id) => ({
        id,
        tenantId: null,
        ownershipScope: 'PLATFORM' as const,
        code: `SHIP-${id}`,
        name: 'Shipping test',
        address: 'Synthetic',
        provinceCode: '01',
        wardCode: '001',
        latitude: 0,
        longitude: 0,
        dailyCapacity: 100,
        // This suite tests shipping evidence; calendar boundaries are tested separately.
        operatingStartMinute: 0,
        operatingEndMinute: 1440,
      })),
    });
    await owner.platformUserWarehouse.create({
      data: { platformUserId: actorId, warehouseId },
    });
    const carrier = await owner.carrier.upsert({
      where: { code: 'GHN' },
      create: { code: 'GHN', name: 'GHN' },
      update: {},
    });
    carrierId = carrier.id;
    const carrierService = await owner.carrierService.create({
      data: {
        carrierId,
        code: namespace,
        name: 'Shipping test service',
        transportMode: 'ROAD',
        volumetricDivisor: 6000,
      },
    });
    serviceId = carrierService.id;
    for (const code of ['LABEL_VERIFYING', 'LABEL_CREATED'])
      await owner.standardShipmentStatus.upsert({
        where: { code },
        create: { code, name: code },
        update: {},
      });
    await owner.standardShipmentStatus.upsert({
      where: { code: 'SHIPPING_TEST_CREATED' },
      create: { code: 'SHIPPING_TEST_CREATED', name: 'Synthetic test status' },
      update: {},
    });
    const crypto = new CredentialCrypto(
      new ConfigService({
        CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      }),
    );
    // Only the external carrier boundary is mocked; account writes use real PLATFORM RLS.
    const ping = new CarrierPingService(
      {
        request: jest
          .fn()
          .mockResolvedValue({ status: 200, data: { code: 200 } }),
      },
      new CarrierEndpointResolver(app),
      new CatalogClock(),
      new ConfigService({}),
    );
    const accounts = new CarrierAccountService(
      new PrismaCarrierAccountRepository(app),
      crypto,
      ping,
      new ConfigService({ CREDENTIAL_ENCRYPTION_KEY_VERSION: 'test-v1' }),
    );
    const context = {
      actorScope: 'PLATFORM' as const,
      platformUserId: actorId,
      action: 'carrier.create' as const,
    };
    const credentials = {
      apiToken: 'synthetic-shipping-test-token',
      shopId: '12345',
    };
    const account = await accounts.create(context, {
      warehouseId,
      carrierId,
      credentials,
      pickupMapping: { shop_id: '12345' },
    });
    otherAccountId = (
      await accounts.create(context, {
        warehouseId: otherWarehouseId,
        carrierId,
        credentials,
        pickupMapping: { shop_id: '12345' },
      })
    ).id;
    input = {
      databaseUrl: url,
      nodeEnv: 'test',
      enabled: '1',
      warehouseId,
      packedByPlatformUserId: actorId,
      carrierAccountId: account.id,
      namespace,
    };
    fixture = await seedPackedFixture(input);
  });
  beforeEach(async () => {
    if (fixture)
      await owner.shipment.deleteMany({
        where: { tenantId: fixture.tenantId },
      });
  });
  afterAll(async () => {
    if (!owner) return;
    // Finalized packing and its referenced actor/warehouse are immutable audit data.
    // Keep namespaced fixtures until the dedicated test database is disposed of.
    // Teardown must not disable triggers or delete that evidence to reset a suite.
    await Promise.all([owner.$disconnect(), app.$disconnect()]);
  });
  function children() {
    if (!fixture.fulfillmentOrderIds) throw new Error('Seed required');
    return fixture.fulfillmentOrderIds;
  }
  it('SH-01/02 and CA-09: accepts a scoped booking and rejects another warehouse account', async () => {
    const valid = shipment(children()[0]!);
    const saved = await owner.shipment.create({ data: valid });
    expect(saved.carrierAccountId).toBe(input.carrierAccountId);
    await owner.shipment.delete({ where: { id: saved.id } });
    await expect(
      owner.shipment.create({
        data: shipment(children()[0]!, { carrierAccountId: otherAccountId }),
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    await expect(
      owner.shipment.create({
        data: shipment(children()[0]!, { carrierId: randomUUID() }),
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    const otherSeller = randomUUID();
    await owner.tenant.create({
      data: {
        id: otherSeller,
        name: 'Negative fixture seller',
        slug: `shipping-other-${otherSeller}`,
      },
    });
    try {
      await expect(
        owner.shipment.create({
          data: shipment(children()[0]!, { tenantId: otherSeller }),
        }),
      ).rejects.toMatchObject({ code: 'P2003' });
    } finally {
      await owner.tenant.delete({ where: { id: otherSeller } });
    }
    expect(
      await owner.shipment.count({ where: { tenantId: fixture.tenantId } }),
    ).toBe(0);
  });
  it('SH-03/04: concurrent UNKNOWN bookings reserve one active outbound slot', async () => {
    const results = await Promise.allSettled([
      owner.shipment.create({ data: shipment(children()[0]!) }),
      owner.shipment.create({ data: shipment(children()[0]!) }),
    ]);
    expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    await expect(
      owner.shipment.create({ data: shipment(children()[0]!) }),
    ).rejects.toMatchObject({ code: 'P2002' });
    const existing = await owner.shipment.findFirstOrThrow({
      where: { tenantId: fixture.tenantId },
    });
    await expect(
      owner.shipment.update({
        where: { id: existing.id },
        data: { active: false },
      }),
    ).rejects.toThrow();
  });
  it('SH-05: carrier tracking number is unique across parcels', async () => {
    const trackingNumber = `SYNTHETIC-${randomUUID()}`;
    await owner.shipment.create({
      data: shipment(children()[1]!, {
        trackingNumber,
        bookingState: 'CONFIRMED',
      }),
    });
    await expect(
      owner.shipment.create({
        data: shipment(children()[2]!, {
          trackingNumber,
          bookingState: 'CONFIRMED',
        }),
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
  it('SH-06: packing record is required and zero measurements are rejected', async () => {
    await expect(
      owner.shipment.create({ data: shipment(children().at(-1)!) }),
    ).rejects.toThrow('confirmed packing');
    await expect(
      owner.packingRecord.update({
        where: { fulfillmentOrderId: children()[0]! },
        data: { actualWeightG: 0 },
      }),
    ).rejects.toThrow();
  });
  it('SH-07: fee snapshots retain exact decimal values after a tariff change', async () => {
    const saved = await owner.shipment.create({
      data: shipment(children()[0]!),
    });
    const card = await owner.carrierRateCard.create({
      data: {
        carrierId,
        serviceId,
        zone: namespace,
        baseWeightG: 500,
        basePrice: '10001.25',
        stepWeightG: 500,
        stepPrice: 1,
        effectiveAt: new Date(),
      },
    });
    try {
      await owner.carrierRateCard.update({
        where: { id: card.id },
        data: { basePrice: '99999.99', version: 2 },
      });
    } finally {
      await owner.carrierRateCard.delete({ where: { id: card.id } });
    }
    const persisted = await owner.shipment.findUniqueOrThrow({
      where: { id: saved.id },
    });
    expect(persisted.purchaseExpectedFeeVnd?.toString()).toBe(
      '9007199254740993',
    );
    expect(persisted.shippingFee.toFixed(2)).toBe('10001.25');
  });
  it('SH-08: child COD sums to the parent and each shipment remains linked to its child', async () => {
    const split = await owner.fulfillmentOrder.findMany({
      where: {
        tenantId: fixture.tenantId,
        parentOrder: { externalOrderCode: `${namespace}-split` },
      },
      orderBy: { sequenceNo: 'asc' },
    });
    const parent = await owner.order.findUniqueOrThrow({
      where: { id: split[0]!.parentOrderId },
    });
    expect(
      split
        .reduce((sum, row) => sum.plus(row.codAmount), new Prisma.Decimal(0))
        .eq(parent.codAmount),
    ).toBe(true);
    for (const child of split) {
      const saved = await owner.shipment.create({ data: shipment(child.id) });
      expect(saved.fulfillmentOrderId).toBe(child.id);
    }
  });
  it('SH-09: shipment and outbox both roll back after an injected transaction error', async () => {
    const data = shipment(children()[0]!);
    const eventId = randomUUID();
    await expect(
      app.withOrcaContext(
        {
          actorScope: 'PLATFORM',
          platformUserId: actorId,
          tenantId: fixture.tenantId,
          warehouseId,
          action: 'shipment.create',
        },
        async (tx) => {
          await tx.shipment.createMany({ data: [data] });
          await publishOutboxEvent(tx, {
            eventId,
            topic: 'shipment.status_changed',
            schemaVersion: 1,
            occurredAt: '2026-10-07T00:00:00Z',
            payload: {
              shipmentId: data.id!,
              fulfillmentOrderId: data.fulfillmentOrderId,
              orderId: fixture.orderIds[0]!,
              carrierCode: 'GHN',
              externalEventId: randomUUID(),
              eventTime: '2026-10-07T00:00:00Z',
              previousStatus: 'LABEL_VERIFYING',
              status: 'LABEL_CREATED',
              correlationId: randomUUID(),
            },
          });
          throw new Error('injected rollback');
        },
      ),
    ).rejects.toThrow('injected rollback');
    expect(await owner.shipment.count({ where: { id: data.id } })).toBe(0);
    expect(await owner.outboxEvent.count({ where: { id: eventId } })).toBe(0);
  });
  it('SH-13: reruns preserve IDs/counts and production or non-test targets are refused', async () => {
    const second = await seedPackedFixture(input);
    expect(second).toEqual(fixture);
    expect(
      await owner.fulfillmentOrder.count({
        where: { tenantId: fixture.tenantId },
      }),
    ).toBe(5);
    expect(() =>
      validateFixtureTarget({ ...input, nodeEnv: 'production' }),
    ).toThrow('UNSAFE_TARGET');
    expect(() =>
      validateFixtureTarget({
        ...input,
        databaseUrl: 'postgresql://x:x@db.example.com/orca',
      }),
    ).toThrow('UNSAFE_TARGET');
  });
  it('SH-14: cleanup refuses finalized packing and preserves its evidence and references', async () => {
    const before = await owner.packingRecord.findMany({
      where: { tenantId: fixture.tenantId },
      orderBy: { id: 'asc' },
    });
    expect(before).toHaveLength(4);
    await expect(
      owner.packingRecord.deleteMany({
        where: { tenantId: fixture.tenantId },
      }),
    ).rejects.toThrow('Packed physical evidence is immutable');
    await expect(seedPackedFixture(input, true)).rejects.toThrow(
      'PACKED_FIXTURE.PACKING_EVIDENCE_EXISTS',
    );
    expect(
      await owner.packingRecord.findMany({
        where: { tenantId: fixture.tenantId },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(before);
    expect(await seedPackedFixture(input)).toEqual(fixture);
  });
});
