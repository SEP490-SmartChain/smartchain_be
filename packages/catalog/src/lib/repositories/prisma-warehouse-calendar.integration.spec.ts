import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { PrismaWarehouseRepository } from './prisma-warehouse.repository';

const run = process.env['ORCA_DB_TEST_APP_URL'] ? describe : describe.skip;
run(
  'SS-1305 calendar on disposable PostgreSQL with restricted live principals',
  () => {
    let owner: PrismaService,
      db: PrismaService,
      repo: PrismaWarehouseRepository;
    let managerId: string, foreignManagerId: string;
    let warehouseId: string;
    const tenantId = randomUUID();
    const warehouses: string[] = [],
      actors: string[] = [],
      orders: string[] = [];
    const context = (): Extract<
      OrcaDatabaseContext,
      { actorScope: 'PLATFORM' }
    > => ({
      actorScope: 'PLATFORM',
      platformUserId: managerId,
      warehouseId,
      action: 'warehouse.read',
    });
    const instant = (time = '10:00') => new Date(`2026-10-20T${time}:00+07:00`);
    beforeAll(async () => {
      const appUrl = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
      const ownerUrl = new URL(process.env['ORCA_DB_TEST_OWNER_URL'] ?? '');
      if (
        !appUrl.pathname.endsWith('_test') ||
        appUrl.host !== ownerUrl.host ||
        appUrl.pathname !== ownerUrl.pathname ||
        !['localhost', '127.0.0.1'].includes(appUrl.hostname)
      )
        throw new Error(
          'Explicit matching loopback disposable test database required',
        );
      owner = new PrismaService({
        datasources: { db: { url: ownerUrl.toString() } },
      });
      db = new PrismaService({
        datasources: { db: { url: appUrl.toString() } },
      });
      const [role] = await db.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      repo = new PrismaWarehouseRepository(db);
      const roleRecord = await owner.role.upsert({
        where: { code: 'WAREHOUSE_MANAGER' },
        update: {},
        create: { code: 'WAREHOUSE_MANAGER', name: 'WAREHOUSE_MANAGER' },
      });
      for (let i = 0; i < 2; i++) {
        const user = await owner.platformUser.create({
          data: {
            id: randomUUID(),
            email: `calendar-${randomUUID()}@example.test`,
            fullName: 'Calendar test manager',
            passwordHash: 'synthetic-test-hash',
            status: 'ACTIVE',
          },
        });
        actors.push(user.id);
        await owner.platformUserRole.create({
          data: { platformUserId: user.id, roleId: roleRecord.id },
        });
      }
      const [manager, foreignManager] = actors;
      if (!manager || !foreignManager)
        throw new Error('Missing calendar test principals');
      managerId = manager;
      foreignManagerId = foreignManager;
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Calendar test seller',
          slug: `calendar-${tenantId}`,
          status: 'ACTIVE',
        },
      });
    });
    beforeEach(async () => {
      const warehouse = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: `CAL-${randomUUID()}`,
          name: 'Calendar test warehouse',
          address: 'Synthetic test street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 0,
          longitude: 0,
          dailyCapacity: 10,
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      warehouseId = warehouse.id;
      warehouses.push(warehouseId);
      await owner.platformUserWarehouse.create({
        data: { platformUserId: managerId, warehouseId },
      });
    });
    afterAll(async () => {
      await owner.fulfillmentOrder.deleteMany({
        where: { warehouseId: { in: warehouses } },
      });
      await owner.order.deleteMany({ where: { id: { in: orders } } });
      await owner.warehouseBlackout.deleteMany({
        where: { warehouseId: { in: warehouses } },
      });
      await owner.platformUserWarehouse.deleteMany({
        where: { platformUserId: { in: actors } },
      });
      await owner.outboxEvent.deleteMany({
        where: { warehouseId: { in: warehouses } },
      });
      await owner.warehouse.deleteMany({ where: { id: { in: warehouses } } });
      await owner.platformUserRole.deleteMany({
        where: { platformUserId: { in: actors } },
      });
      await owner.platformUser.deleteMany({ where: { id: { in: actors } } });
      await owner.tenant.delete({ where: { id: tenantId } });
      await owner.$disconnect();
      await db.$disconnect();
    });
    it.each([
      ['07:59', false, false],
      ['08:00', true, true],
      ['13:59', true, true],
      ['14:00', true, false],
      ['14:01', true, false],
      ['17:59', true, false],
      ['18:00', false, false],
    ])(
      'evaluates operating/cutoff boundaries at %s Vietnam time',
      async (time, eligible, sameDay) => {
        await owner.warehouse.update({
          where: { id: warehouseId },
          data: { operatingStartMinute: 480, operatingEndMinute: 1080 },
        });
        const result = await repo.calendar(
          context(),
          warehouseId,
          instant(time as string),
        );
        expect(result).toMatchObject({
          localDate: '2026-10-20',
          intakeEligible: eligible,
          allocationEligible: eligible,
          sameDayHandoverEligible: sameDay,
        });
      },
    );
    it('uses local date across UTC midnight and observes weekdays and closed dates', async () => {
      await repo.update(
        { ...context(), action: 'warehouse.update' },
        {
          id: warehouseId,
          expectedVersion: 1,
          workingDays: [1, 2, 3, 4, 5],
          closedDates: ['2026-10-20'],
        },
      );
      const holiday = await repo.calendar(
        context(),
        warehouseId,
        new Date('2026-10-19T17:00:00Z'),
      );
      expect(holiday.localDate).toBe('2026-10-20');
      expect(holiday.intakeEligible).toBe(false);
      expect(holiday.reasons).toContain('CLOSED_DAY');
      const sunday = await repo.calendar(
        context(),
        warehouseId,
        new Date('2026-10-25T03:00:00Z'),
      );
      expect(sunday.intakeEligible).toBe(false);
      expect(sunday.reasons).toContain('CLOSED_DAY');
    });
    it.each([
      ['2026-02-30'],
      ['2026-12-25', '2026-12-25'],
      ['not-a-date'],
      ['0000-01-01'],
    ])(
      'rejects invalid closed dates without changing version',
      async (...dates) => {
        await expect(
          repo.update(
            { ...context(), action: 'warehouse.update' },
            { id: warehouseId, expectedVersion: 1, closedDates: dates },
          ),
        ).rejects.toMatchObject({ code: 'WAREHOUSE.INVALID_CALENDAR' });
        expect(
          (await repo.calendar(context(), warehouseId, instant())).version,
        ).toBe(1);
      },
    );
    it('database constraints reject invalid calendars even outside the DTO', async () => {
      await expect(
        owner.warehouse.update({
          where: { id: warehouseId },
          data: { workingDays: [] },
        }),
      ).rejects.toThrow();
      await expect(
        owner.warehouse.update({
          where: { id: warehouseId },
          data: { closedDates: ['2026-02-30'] },
        }),
      ).rejects.toThrow();
    });
    it('downtime start is inclusive, end exclusive, and overlapping downtime remains blocking', async () => {
      for (const [start, end] of [
        ['10:00', '12:00'],
        ['11:00', '13:00'],
      ]) {
        await owner.warehouseBlackout.create({
          data: {
            warehouseId,
            startAt: instant(start),
            endAt: instant(end),
            reason: 'Calendar test downtime',
            operationKey: randomUUID(),
          },
        });
      }
      for (const [time, expected] of [
        ['09:59', true],
        ['10:00', false],
        ['12:00', false],
        ['13:00', true],
      ] as const) {
        expect(
          (await repo.calendar(context(), warehouseId, instant(time)))
            .intakeEligible,
        ).toBe(expected);
      }
    });
    it('concurrent calendar edit and downtime use one reviewed warehouse revision', async () => {
      const results = await Promise.allSettled([
        repo.update(
          { ...context(), action: 'warehouse.update' },
          { id: warehouseId, expectedVersion: 1, workingDays: [1, 2, 3, 4, 5] },
        ),
        repo.schedule(
          { ...context(), action: 'warehouse_downtime.create' },
          warehouseId,
          {
            expectedVersion: 1,
            operationKey: randomUUID(),
            startAt: instant(),
            endAt: instant('11:00'),
            reason: 'Concurrent calendar test',
          },
        ),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.find((result) => result.status === 'rejected'),
      ).toMatchObject({ reason: { code: 'WAREHOUSE.STALE' } });
      expect(
        (await repo.calendar(context(), warehouseId, instant())).version,
      ).toBe(2);
    });
    it('denies unassigned/revoked Manager reads and mutation, including helper access', async () => {
      await expect(
        repo.calendar(
          { ...context(), platformUserId: foreignManagerId },
          warehouseId,
          instant(),
        ),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.NOT_FOUND' });
      await owner.platformUserWarehouse.deleteMany({
        where: { platformUserId: managerId, warehouseId },
      });
      await expect(
        repo.calendar(context(), warehouseId, instant()),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.NOT_FOUND' });
      expect(
        await repo.update(
          { ...context(), action: 'warehouse.update' },
          { id: warehouseId, expectedVersion: 1, workingDays: [1] },
        ),
      ).toBeNull();
      await expect(
        db.$queryRaw`SELECT orca_warehouse_calendar_facts(${warehouseId}::uuid,now())`,
      ).rejects.toThrow();
      expect(
        (
          await db.$queryRaw<
            { calendar: unknown }[]
          >`SELECT orca_warehouse_calendar(${warehouseId}::uuid,now()) AS calendar`
        )[0]?.calendar,
      ).toBeNull();
    });
    it('concurrent allocation cannot overbook the daily capacity; cancellation releases its slot', async () => {
      await owner.warehouse.update({
        where: { id: warehouseId },
        data: { dailyCapacity: 1 },
      });
      const order = await owner.order.create({
        data: {
          tenantId,
          externalOrderCode: `CAL-${randomUUID()}`,
          sourceChannel: 'API',
          recipientName: 'Synthetic recipient',
          recipientPhone: '0900000000',
          recipientAddress: 'Synthetic address',
          toProvinceCode: '01',
          toWardCode: '001',
          declaredValue: '0',
          codAmount: '0',
          totalAmount: '0',
          shippingFeePayer: 'SENDER',
          customerShippingFee: '0',
        },
      });
      orders.push(order.id);
      const create = (sequenceNo: number) =>
        owner.fulfillmentOrder.create({
          data: {
            tenantId,
            parentOrderId: order.id,
            warehouseId,
            sequenceNo,
            codAmount: '0',
            chargeableWeightG: 100,
          },
        });
      const results = await Promise.allSettled([create(1), create(2)]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const full = await repo.calendar(context(), warehouseId, new Date());
      expect(full).toMatchObject({
        capacityUsed: 1,
        capacityRemaining: 0,
        allocationEligible: false,
        intakeEligible: true,
      });
      await owner.fulfillmentOrder.updateMany({
        where: { warehouseId },
        data: { status: 'CANCELLED' },
      });
      expect(
        (await repo.calendar(context(), warehouseId, new Date()))
          .allocationEligible,
      ).toBe(true);
      await create(3);
    });
  },
);
