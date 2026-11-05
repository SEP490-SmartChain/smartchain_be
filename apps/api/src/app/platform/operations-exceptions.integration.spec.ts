import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient, type OrderStatus } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  OperationsExceptionService,
  RedisOperationsQueueReader,
} from '@orca/platform';
import { OperationsWorkerService } from '@orca/platform';
import { OrderNormalizerService, OrderLifecycleService } from '@orca/orders';
import type { OrderAddressDirectory } from '@orca/catalog';
import { DispatchRepository } from '@orca/dispatch';
import {
  operationsRecoveryResult,
  type OperationsRecoveryPort,
} from '@orca/shared';

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  Boolean(process.env['OPERATIONS_TEST_APP_URL']);
function safeUrl(key: string): string {
  const value = process.env[key];
  if (!enabled || !value || new URL(value).hostname !== '127.0.0.1')
    throw new Error('Disposable loopback services required.');
  return value;
}
(enabled ? describe : describe.skip)(
  'SS-1221 actual PostgreSQL/Redis exception commands',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      service: OperationsExceptionService;
    const tenantId = randomUUID(),
      warehouseId = randomUUID(),
      otherWarehouseId = randomUUID();
    const actors = {
      OPS_DISPATCHER: randomUUID(),
      ORCA_ADMIN: randomUUID(),
      WAREHOUSE_MANAGER: randomUUID(),
      WAREHOUSE_STAFF: randomUUID(),
      ORCA_ACCOUNTANT: randomUUID(),
    };
    const context = (
      role: keyof typeof actors = 'OPS_DISPATCHER',
      action: OrcaDatabaseContext['action'] = 'exception.update',
    ): OrcaDatabaseContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actors[role],
      action,
    });
    const recovery: OperationsRecoveryPort = {
      recover: async (tx, _actor, target) => {
        const [result] = await tx.$queryRaw<
          { data: unknown }[]
        >`SELECT public.orca_order_exception_recover(${target.id}::uuid) AS data`;
        return operationsRecoveryResult(result?.data);
      },
    };
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: safeUrl('OPERATIONS_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: safeUrl('OPERATIONS_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: safeUrl('OPERATIONS_TEST_WORKER_URL') } },
      });
      const correctionOwner = new OrderLifecycleService(app, {
        get: async () => [
          {
            type: 'PROVINCE',
            code: '01',
            name: 'Synthetic province',
            parentCode: null,
          },
          {
            type: 'WARD',
            code: '00001',
            name: 'Synthetic ward',
            parentCode: '01',
          },
        ],
      } as unknown as OrderAddressDirectory);
      service = new OperationsExceptionService(app, recovery, {
        validate: (input) => correctionOwner.validateExceptionCorrection(input),
        locations: () => correctionOwner.correctionLocations(),
        read: (tx, _actor, target) =>
          correctionOwner.readExceptionCorrection(tx, target.id),
        apply: (tx, _actor, target, input, operationId) =>
          correctionOwner.correctException(tx, target.id, operationId, input),
      });
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Synthetic operations seller',
          slug: `ops-${tenantId}`,
        },
      });
      for (const id of [warehouseId, otherWarehouseId])
        await owner.warehouse.create({
          data: {
            id,
            code: id,
            name: `Synthetic ${id}`,
            address: 'Synthetic',
            provinceCode: '01',
            wardCode: '00001',
            dailyCapacity: 1000,
            latitude: 21,
            longitude: 105,
            operatingStartMinute: 0,
            operatingEndMinute: 1440,
            cutoffMinute: 1439,
          },
        });
      for (const [role, id] of Object.entries(actors)) {
        await owner.platformUser.create({
          data: {
            id,
            email: `${id}@example.test`,
            fullName: role,
            passwordHash: 'synthetic-test-only',
          },
        });
        const grant = await owner.role.findFirstOrThrow({
          where: { code: role },
        });
        await owner.platformUserRole.create({
          data: { platformUserId: id, roleId: grant.id },
        });
        if (
          ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'].includes(
            role,
          )
        )
          await owner.platformUserWarehouse.create({
            data: { platformUserId: id, warehouseId },
          });
      }
    });
    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });
    async function failedOrder(
      status: OrderStatus = 'FAILED',
      reasonCode = 'ORDER.FAILED',
    ) {
      const order = await owner.order.create({
        data: {
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'synthetic',
          recipientName: 'PRIVATE RECIPIENT',
          recipientPhone: '0900000000',
          recipientAddress: 'PRIVATE ADDRESS',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: '100000',
          codAmount: '100000',
          totalAmount: '100000',
          customerShippingFee: '0',
          shippingFeePayer: 'RECIPIENT',
          status,
          holdReason:
            status === 'FAILED'
              ? 'VALIDATION_FAILED'
              : 'ALLOCATION_COST_INPUT_REQUIRED',
        },
      });
      const exception = await owner.operationalException.create({
        data: {
          tenantId,
          aggregateType: 'order',
          aggregateId: order.id,
          orderId: order.id,
          reasonCode,
          status: 'OPEN',
          correlationId: randomUUID(),
          evidenceRefs: { secret: 'PRIVATE PAYLOAD' },
        },
      });
      return { order, exception };
    }
    async function carrierFailure(qaWithFallback?: boolean) {
      const { order } = await failedOrder('ALLOCATED');
      await owner.order.update({
        where: { id: order.id },
        data: { holdReason: null },
      });
      const child = await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: order.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: '0',
          chargeableWeightG: 100,
          status: 'PACKED',
        },
      });
      const packing = await owner.packingRecord.create({
        data: {
          tenantId,
          fulfillmentOrderId: child.id,
          warehouseId,
          actualWeightG: 100,
          actualLengthCm: '10',
          actualWidthCm: '10',
          actualHeightCm: '10',
          packedAt: new Date(),
          contentVerifiedAt: new Date(),
          packedByPlatformUserId: actors.WAREHOUSE_STAFF,
        },
      });
      const carrier = await owner.carrier.create({
        data: { code: randomUUID(), name: 'Synthetic carrier' },
      });
      const carrierService = await owner.carrierService.create({
        data: {
          carrierId: carrier.id,
          code: 'ROAD',
          name: 'Synthetic road',
          transportMode: 'ROAD',
          volumetricDivisor: 6000,
        },
      });
      const account = await owner.carrierAccount.create({
        data: {
          warehouseId,
          carrierId: carrier.id,
          environment: 'SANDBOX',
          authType: 'API_TOKEN',
          encryptedCredentials: { synthetic: true },
          maskedPreview: 'synthetic',
          pickupMapping: {},
          status: 'CONNECTED',
          keyVersion: 'synthetic',
        },
      });
      const shipment = await owner.shipment.create({
        data: {
          tenantId,
          fulfillmentOrderId: child.id,
          warehouseId,
          packingRecordId: packing.id,
          carrierId: carrier.id,
          carrierAccountId: account.id,
          serviceId: carrierService.id,
          status: 'BOOKING_PENDING',
          chargeableWeightG: 100,
          shippingFee: '10000',
          codAmountVnd: '0',
          ratingSnapshot: { synthetic: true },
          sellerFreightSnapshotVnd: '10000',
          purchaseExpectedFeeVnd: '8000',
          bookingState: 'UNKNOWN',
          bookingRef: `stable-${randomUUID()}`,
          dispatchSnapshot:
            qaWithFallback === undefined
              ? { synthetic: true }
              : await reviewDispatchSnapshot(
                  packing.version,
                  carrier.id,
                  carrierService.id,
                  account.id,
                  qaWithFallback,
                ),
        },
      });
      const exception = await owner.operationalException.create({
        data: {
          tenantId,
          warehouseId,
          aggregateType: 'shipment',
          aggregateId: shipment.id,
          reasonCode: 'DISPATCH.UNKNOWN',
          status: 'OPEN',
          correlationId: randomUUID(),
          evidenceRefs: {},
        },
      });
      return { order, child, packing, shipment, exception };
    }
    it('collects failed orders once and excludes buyer/financial/raw queue data from the API', async () => {
      const fixture = await failedOrder();
      await worker.withSystemJobContext(
        'exception_collect',
        'exception.create',
        (tx) => tx.$executeRaw`SELECT public.orca_operations_collect_sources()`,
      );
      await worker.withSystemJobContext(
        'exception_collect',
        'exception.create',
        (tx) => tx.$executeRaw`SELECT public.orca_operations_collect_sources()`,
      );
      expect(
        await owner.operationalException.count({
          where: { orderId: fixture.order.id },
        }),
      ).toBe(1);
      const page = await service.list(
        context('OPS_DISPATCHER', 'exception.read'),
        {},
      );
      expect(page.items.some((item) => item.id === fixture.exception.id)).toBe(
        true,
      );
      const serialized = JSON.stringify(page);
      for (const secret of [
        'PRIVATE',
        'recipient',
        'codAmount',
        'declaredValue',
        'evidenceRefs',
      ])
        expect(serialized).not.toContain(secret);
    });
    it('atomically prepares one retry, records its audit and replays without duplicating outbox work', async () => {
      const { order, exception } = await failedOrder();
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Input corrected; revalidate',
      };
      const first = await service.command(context(), exception.id, command);
      expect(await service.command(context(), exception.id, command)).toEqual(
        first,
      );
      expect(
        (await owner.order.findUniqueOrThrow({ where: { id: order.id } }))
          .status,
      ).toBe('RECEIVED');
      expect(
        await owner.exceptionOperation.count({
          where: { exceptionId: exception.id },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: {
            id: command.operationId,
            type: 'operations.retry_requested',
          },
        }),
      ).toBe(1);
      await expect(
        service.command(context(), exception.id, {
          ...command,
          note: 'Changed content',
        }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.IDEMPOTENCY_CONFLICT' });
      await expect(
        service.command(context(), exception.id, {
          ...command,
          operationId: randomUUID(),
          expectedVersion: 2,
        }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.SOURCE_STATE_CHANGED' });
    });
    it('serializes concurrent operators and rejects stale notes instead of overwriting evidence', async () => {
      const { exception } = await failedOrder();
      const outcomes = await Promise.allSettled(
        [1, 2].map((n) =>
          service.command(context(), exception.id, {
            operationId: randomUUID(),
            expectedVersion: 1,
            kind: 'NOTE',
            note: `Investigation ${n}`,
          }),
        ),
      );
      expect(
        outcomes.filter((item) => item.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        await owner.exceptionOperation.count({
          where: { exceptionId: exception.id },
        }),
      ).toBe(1);
      expect(
        (
          await owner.operationalException.findUniqueOrThrow({
            where: { id: exception.id },
          })
        ).version,
      ).toBe(2);
    });
    it('rolls back domain preparation and journal when the durable outbox cannot commit', async () => {
      const first = await failedOrder();
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Atomic retry intent',
      };
      await service.command(context(), first.exception.id, command);
      const second = await failedOrder();
      const secondCommand = {
        ...command,
        correction: {
          expectedOrderVersion: second.order.version,
          recipientAddress: 'Synthetic address that must roll back',
          toProvinceCode: '01',
          toWardCode: '00001',
        },
      };
      await expect(
        service.command(context(), second.exception.id, secondCommand),
      ).rejects.toThrow();
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: second.order.id },
          })
        ).recipientAddress,
      ).toBe(second.order.recipientAddress);
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: second.order.id },
          })
        ).status,
      ).toBe('FAILED');
      expect(
        (
          await owner.operationalException.findUniqueOrThrow({
            where: { id: second.exception.id },
          })
        ).version,
      ).toBe(1);
      expect(
        await owner.exceptionOperation.count({
          where: { exceptionId: second.exception.id },
        }),
      ).toBe(0);
    });
    it('UC-114 records address corrections before resubmitting the same blocked order without changing money', async () => {
      const fixture = await failedOrder();
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Correct supported delivery address',
        correction: {
          expectedOrderVersion: fixture.order.version,
          recipientAddress: 'Synthetic corrected delivery address',
          toProvinceCode: '01',
          toWardCode: '00001',
        },
      };
      await service.command(context(), fixture.exception.id, command);
      const corrected = await owner.order.findUniqueOrThrow({
        where: { id: fixture.order.id },
      });
      expect(corrected.recipientAddress).toBe(
        command.correction.recipientAddress,
      );
      expect(corrected.id).toBe(fixture.order.id);
      expect(corrected.codAmount.toString()).toBe(
        fixture.order.codAmount.toString(),
      );
      expect(corrected.totalAmount.toString()).toBe(
        fixture.order.totalAmount.toString(),
      );
      expect(corrected.status).toBe('RECEIVED');
      const audit = await owner.exceptionOperation.findFirstOrThrow({
        where: { exceptionId: fixture.exception.id },
      });
      expect(audit.correctionEvidence).toMatchObject({
        before: { recipientAddress: fixture.order.recipientAddress },
        after: { recipientAddress: command.correction.recipientAddress },
      });
      const safeView = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        fixture.exception.id,
      );
      expect(safeView.operations[0]?.kind).toBe('CORRECT');
      expect(JSON.stringify(safeView)).not.toContain(
        command.correction.recipientAddress,
      );
      const changed = {
        ...command,
        correction: {
          ...command.correction,
          recipientAddress: 'Changed retry content',
        },
      };
      await expect(
        service.command(context(), fixture.exception.id, changed),
      ).rejects.toMatchObject({ code: 'OPERATIONS.IDEMPOTENCY_CONFLICT' });
    });
    it('UC-114 exposes editable address only to Ops and rejects unsupported location codes without changing the source', async () => {
      const fixture = await failedOrder();
      const source = await service.correctionSource(
        context(),
        fixture.exception.id,
      );
      expect(source.recipientAddress).toBe(fixture.order.recipientAddress);
      expect(source).not.toHaveProperty('recipientName');
      expect(source).not.toHaveProperty('codAmount');
      for (const role of [
        'ORCA_ADMIN',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
        'ORCA_ACCOUNTANT',
      ] as const)
        await expect(
          service.correctionSource(context(role), fixture.exception.id),
        ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Invalid administrative mapping',
        correction: {
          expectedOrderVersion: fixture.order.version,
          recipientAddress: 'Synthetic corrected address',
          toProvinceCode: '99',
          toWardCode: '99999',
        },
      };
      await expect(
        service.command(context(), fixture.exception.id, command),
      ).rejects.toMatchObject({ code: 'OPERATIONS.INVALID_CORRECTION' });
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: fixture.order.id },
          })
        ).recipientAddress,
      ).toBe(fixture.order.recipientAddress);
      expect(
        await owner.exceptionOperation.count({
          where: { exceptionId: fixture.exception.id },
        }),
      ).toBe(0);
    });
    it('UC-114 rejects a stale business order version even when the exception version is unchanged', async () => {
      const fixture = await failedOrder();
      await owner.order.update({
        where: { id: fixture.order.id },
        data: {
          recipientAddress: 'Synthetic newer owner address',
          version: { increment: 1 },
        },
      });
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Stale correction',
        correction: {
          expectedOrderVersion: fixture.order.version,
          recipientAddress: 'Synthetic stale address',
          toProvinceCode: '01',
          toWardCode: '00001',
        },
      };
      await expect(
        service.command(context(), fixture.exception.id, command),
      ).rejects.toMatchObject({ code: 'OPERATIONS.STALE_VERSION' });
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: fixture.order.id },
          })
        ).recipientAddress,
      ).toBe('Synthetic newer owner address');
    });
    it('UC-114 does not alter orders which already have physical execution or an uncertain label', async () => {
      const fixture = await carrierFailure();
      const blocked = await owner.operationalException.create({
        data: {
          tenantId,
          orderId: fixture.order.id,
          aggregateType: 'order',
          aggregateId: fixture.order.id,
          reasonCode: 'ORDER.FAILED',
          status: 'OPEN',
          correlationId: randomUUID(),
          evidenceRefs: {},
        },
      });
      await owner.order.update({
        where: { id: fixture.order.id },
        data: { status: 'FAILED', holdReason: 'VALIDATION_FAILED' },
      });
      await expect(
        service.correctionSource(context(), blocked.id),
      ).rejects.toMatchObject({ code: 'OPERATIONS.CORRECTION_UNAVAILABLE' });
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Cannot overwrite booked work',
        correction: {
          expectedOrderVersion: fixture.order.version,
          recipientAddress: 'Synthetic forbidden change',
          toProvinceCode: '01',
          toWardCode: '00001',
        },
      };
      await expect(
        service.command(context(), blocked.id, command),
      ).rejects.toMatchObject({ code: 'OPERATIONS.CORRECTION_UNAVAILABLE' });
      expect(
        (
          await owner.shipment.findUniqueOrThrow({
            where: { id: fixture.shipment.id },
          })
        ).bookingRef,
      ).toBe(fixture.shipment.bookingRef);
    });
    it('UC-114 preserves the registered seller destination of withdrawal orders', async () => {
      const fixture = await failedOrder();
      const seller = await owner.user.create({
        data: {
          tenantId,
          email: `${randomUUID()}@example.test`,
          passwordHash: 'synthetic-only',
          fullName: 'Synthetic owner',
        },
      });
      await owner.sellerWithdrawalAddress.create({
        data: {
          tenantId,
          recipientName: fixture.order.recipientName,
          recipientPhone: fixture.order.recipientPhone,
          address: fixture.order.recipientAddress,
          provinceCode: fixture.order.toProvinceCode,
          wardCode: fixture.order.toWardCode,
          updatedByUserId: seller.id,
        },
      });
      await owner.order.update({
        where: { id: fixture.order.id },
        data: {
          kind: 'WITHDRAWAL',
          requestedWarehouseId: warehouseId,
          codAmount: '0',
          customerShippingFee: '0',
          shippingFeePayer: 'SENDER',
          withdrawalAddressVersion: 1,
        },
      });
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Cannot reroute withdrawal',
        correction: {
          expectedOrderVersion: fixture.order.version,
          recipientAddress: 'Synthetic different destination',
          toProvinceCode: '01',
          toWardCode: '00001',
        },
      };
      await expect(
        service.command(context(), fixture.exception.id, command),
      ).rejects.toMatchObject({ code: 'OPERATIONS.CORRECTION_UNAVAILABLE' });
      expect(
        (
          await owner.order.findUniqueOrThrow({
            where: { id: fixture.order.id },
          })
        ).recipientAddress,
      ).toBe(fixture.order.recipientAddress);
    });
    it('supports the restricted orca_app API principal provisioned after migrations', async () => {
      const fixture = await failedOrder();
      const url = new URL(safeUrl('OPERATIONS_TEST_APP_URL'));
      url.username = 'orca_app';
      url.password = 'orca_app';
      const otherApp = new PrismaService({
        datasources: { db: { url: url.toString() } },
      });
      try {
        const otherService = new OperationsExceptionService(otherApp, recovery);
        await expect(
          otherService.detail(
            context('OPS_DISPATCHER', 'exception.read'),
            fixture.exception.id,
          ),
        ).resolves.toMatchObject({
          reference: fixture.order.externalOrderCode,
        });
        await expect(
          otherService.command(context(), fixture.exception.id, {
            operationId: randomUUID(),
            expectedVersion: 1,
            kind: 'NOTE',
            note: 'Verified secondary API principal',
          }),
        ).resolves.toMatchObject({ status: 'OPEN', version: 2 });
      } finally {
        await otherApp.$disconnect();
      }
    });
    it('does not let a worker session impersonate an Ops actor through a policy predicate', async () => {
      const fixture = await failedOrder();
      const [result] = await worker.withOrcaActor(
        context('OPS_DISPATCHER', 'exception.read'),
        (tx) =>
          tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT public.orca_exception_scope(${tenantId}::uuid,NULL::uuid,${fixture.order.id}::uuid,'order',${fixture.order.id}::uuid,false) AS allowed`,
      );
      expect(result?.allowed).toBe(false);
      await expect(
        app.withSystemJobContext(
          'exception_collect',
          'exception.create',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_operations_collect_sources()`,
        ),
      ).rejects.toThrow();
    });
    it('keeps failed business work open and rejects a completed source retry', async () => {
      const { exception, order } = await failedOrder();
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RESOLVE' as const,
        note: 'Investigated',
      };
      await expect(
        service.command(context(), exception.id, command),
      ).rejects.toMatchObject({ code: 'OPERATIONS.BUSINESS_UNRESOLVED' });
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'DELIVERED', holdReason: null },
      });
      await expect(
        service.command(context(), exception.id, { ...command, kind: 'RETRY' }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.SOURCE_STATE_CHANGED' });
      await expect(
        service.command(context(), exception.id, command),
      ).resolves.toMatchObject({ status: 'RESOLVED' });
    });
    it('does not close a failed allocation queue job until allocation has a business result', async () => {
      const { exception, order } = await failedOrder('VALIDATED');
      await owner.order.update({
        where: { id: order.id },
        data: { holdReason: null },
      });
      const current = await owner.operationalException.update({
        where: { id: exception.id },
        data: {
          reasonCode: 'QUEUE.FAILED',
          evidenceRefs: { queueKind: 'ALLOCATE', queueState: 'FAILED' },
        },
      });
      await expect(
        service.command(context(), exception.id, {
          operationId: randomUUID(),
          expectedVersion: current.version,
          kind: 'RESOLVE',
          note: 'Allocation still has no child work',
        }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.BUSINESS_UNRESOLVED' });
    });
    it.each(['RECEIVED', 'VALIDATED'] as const)(
      'retries a queue failure before processing %s without releasing a business hold',
      async (status) => {
        const { exception, order } = await failedOrder(status);
        await owner.order.update({
          where: { id: order.id },
          data: { holdReason: null },
        });
        const current = await owner.operationalException.update({
          where: { id: exception.id },
          data: {
            reasonCode: 'QUEUE.FAILED',
            evidenceRefs: {
              queueKind: status === 'RECEIVED' ? 'NORMALIZE' : 'ALLOCATE',
              queueState: 'FAILED',
            },
          },
        });
        await expect(
          service.command(context(), exception.id, {
            operationId: randomUUID(),
            expectedVersion: current.version,
            kind: 'RETRY',
            note: 'Infrastructure restored',
          }),
        ).resolves.toMatchObject({ outcome: 'QUEUED' });
      },
    );
    it('keeps Admin/Manager read-only and denies unrelated platform roles', async () => {
      const { exception } = await failedOrder();
      for (const role of [
        'ORCA_ADMIN',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
        'ORCA_ACCOUNTANT',
      ] as const)
        await expect(
          service.command(context(role), exception.id, {
            operationId: randomUUID(),
            expectedVersion: 1,
            kind: 'NOTE',
            note: 'Forbidden mutation',
          }),
        ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });
      await expect(
        service.detail(context('ORCA_ADMIN', 'exception.read'), exception.id),
      ).resolves.toMatchObject({ id: exception.id });
      await expect(
        service.detail(
          context('WAREHOUSE_MANAGER', 'exception.read'),
          exception.id,
        ),
      ).rejects.toMatchObject({ code: 'OPERATIONS.NOT_FOUND' });
    });
    it('rechecks assignment before idempotent replay', async () => {
      const { exception } = await failedOrder();
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'NOTE' as const,
        note: 'Before revocation',
      };
      await service.command(context(), exception.id, command);
      await owner.platformUserWarehouse.updateMany({
        where: {
          platformUserId: actors.OPS_DISPATCHER,
          warehouseId,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      try {
        await expect(
          service.command(context(), exception.id, command),
        ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });
      } finally {
        await owner.platformUserWarehouse.create({
          data: { platformUserId: actors.OPS_DISPATCHER, warehouseId },
        });
      }
    });
    it('preserves the uncertain carrier booking reference and rejects completed labels', async () => {
      const fixture = await carrierFailure();
      const repository = new DispatchRepository(app);
      const carrierService = new OperationsExceptionService(app, {
        recover: (tx, _actor, target) =>
          repository.recoverException(tx, target.id),
      });
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Verify the existing carrier reference',
      };
      await carrierService.command(context(), fixture.exception.id, command);
      const current = await owner.shipment.findUniqueOrThrow({
        where: { id: fixture.shipment.id },
      });
      expect(current.bookingState).toBe('UNKNOWN');
      expect(current.bookingRef).toBe(fixture.shipment.bookingRef);
      expect(current.dispatchSnapshot).toEqual(
        fixture.shipment.dispatchSnapshot,
      );
      await owner.shipment.update({
        where: { id: current.id },
        data: {
          bookingState: 'CONFIRMED',
          labelUrl: 'https://example.test/synthetic-label.pdf',
        },
      });
      await expect(
        carrierService.command(context(), fixture.exception.id, {
          ...command,
          operationId: randomUUID(),
          expectedVersion: 2,
        }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.ALREADY_COMPLETED' });
    });
    it('denies parcel recovery when another child is outside the current warehouse assignment', async () => {
      const fixture = await carrierFailure();
      await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: fixture.order.id,
          warehouseId: otherWarehouseId,
          sequenceNo: 2,
          codAmount: '0',
          chargeableWeightG: 100,
        },
      });
      await expect(
        service.command(context(), fixture.exception.id, {
          operationId: randomUUID(),
          expectedVersion: 1,
          kind: 'NOTE',
          note: 'Cross warehouse mutation',
        }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });
    });
    it('relays a real normalization retry with its event reference and preserves exactly-once downstream effects', async () => {
      const fixture = await failedOrder();
      await owner.order.update({
        where: { id: fixture.order.id },
        data: { codAmount: '0' },
      });
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'RETRY' as const,
        note: 'Address dependency restored',
      };
      await service.command(context(), fixture.exception.id, command);
      const url = new URL(safeUrl('OPERATIONS_TEST_REDIS_URL'));
      const connection = { host: url.hostname, port: Number(url.port) };
      const queues = [
        'q.order.normalize',
        'q.order.allocate',
        'q.shipment.label',
        'q.pick.wave',
      ].map((name) => new Queue(name, { connection }));
      const relay = new OperationsWorkerService(
        worker,
        { scan: jest.fn() },
        ...(queues as [Queue, Queue, Queue, Queue]),
      );
      try {
        await relay.relay();
        await relay.relay();
        const job = await queues[0]?.getJob(`ops-${command.operationId}`);
        expect(job?.data).toEqual({
          tenantId,
          orderId: fixture.order.id,
          eventId: command.operationId,
        });
        expect(
          (
            await owner.outboxEvent.findUniqueOrThrow({
              where: { id: command.operationId },
            })
          ).status,
        ).toBe('PUBLISHED');
        const normalizer = new OrderNormalizerService(worker, {
          get: async () => [
            { type: 'PROVINCE', code: '01', name: 'Synthetic province' },
            {
              type: 'WARD',
              code: '00001',
              parentCode: '01',
              name: 'Synthetic ward',
            },
          ],
        } as unknown as OrderAddressDirectory);
        await normalizer.normalize(job?.data);
        await normalizer.normalize(job?.data);
        expect(
          (
            await owner.order.findUniqueOrThrow({
              where: { id: fixture.order.id },
            })
          ).status,
        ).toBe('VALIDATED');
        expect(
          await owner.outboxEvent.count({
            where: { aggregateId: fixture.order.id, type: 'order.validated' },
          }),
        ).toBe(1);
      } finally {
        await Promise.all(queues.map((queue) => queue.close()));
      }
    });
    it('reads actual dedicated DLQ jobs without persisting payloads or raw error text', async () => {
      const redisUrl = safeUrl('OPERATIONS_TEST_REDIS_URL');
      const url = new URL(redisUrl);
      const connection = { host: url.hostname, port: Number(url.port) };
      const queue = new Queue('synthetic-ops-dlq', { connection });
      const reader = new RedisOperationsQueueReader(
        new ConfigService({ REDIS_URL: redisUrl }),
      );
      try {
        await queue.add(
          'private-job',
          { token: 'PRIVATE TOKEN', buyer: 'PRIVATE RECIPIENT' },
          { jobId: 'private-address@example.test', removeOnComplete: false },
        );
        const scan = await reader.scan();
        expect(scan.jobs.some((job) => job.state === 'DLQ')).toBe(true);
        expect(JSON.stringify(scan)).not.toContain('PRIVATE');
        expect(JSON.stringify(scan)).not.toContain('example.test');
        await worker.withSystemJobContext(
          'exception_collect',
          'exception.create',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify(scan.jobs)}::jsonb)`,
        );
        const records = await owner.operationalException.findMany({
          where: { sourceKey: { startsWith: 'queue:' } },
        });
        expect(records.length).toBeGreaterThan(0);
        expect(JSON.stringify(records)).not.toContain('PRIVATE');
      } finally {
        await reader.onModuleDestroy();
        await queue.obliterate({ force: true });
        await queue.close();
      }
    });
    it('collects an actually failed BullMQ job without exposing its raw failure or payload', async () => {
      const url = new URL(safeUrl('OPERATIONS_TEST_REDIS_URL'));
      const connection = { host: url.hostname, port: Number(url.port) };
      const queue = new Queue('synthetic-ops-failed', { connection });
      const events = new QueueEvents(queue.name, { connection });
      const consumer = new Worker(
        queue.name,
        async () => {
          throw new Error('PRIVATE FAILURE TEXT');
        },
        { connection },
      );
      const reader = new RedisOperationsQueueReader(
        new ConfigService({ REDIS_URL: url.toString() }),
      );
      try {
        await events.waitUntilReady();
        const job = await queue.add(
          'private-job',
          { token: 'PRIVATE TOKEN' },
          { attempts: 1, removeOnFail: false },
        );
        await expect(job.waitUntilFinished(events, 10000)).rejects.toThrow(
          'PRIVATE FAILURE TEXT',
        );
        const scan = await reader.scan();
        expect(scan.jobs.some((item) => item.state === 'FAILED')).toBe(true);
        expect(JSON.stringify(scan)).not.toContain('PRIVATE');
        await worker.withSystemJobContext(
          'exception_collect',
          'exception.create',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify(scan.jobs)}::jsonb)`,
        );
      } finally {
        await consumer.close();
        await events.close();
        await reader.onModuleDestroy();
        await queue.obliterate({ force: true });
        await queue.close();
      }
    });
    it('reports Redis unavailability while keeping stored investigations accessible', async () => {
      const fixture = await failedOrder();
      const queue = {} as Queue;
      const collector = new OperationsWorkerService(
        worker,
        { scan: jest.fn().mockRejectedValue(new Error('PRIVATE REDIS URL')) },
        queue,
        queue,
        queue,
        queue,
      );
      await collector.collect();
      const result = await service.list(
        context('OPS_DISPATCHER', 'exception.read'),
        {},
      );
      expect(result.collection.status).toBe('UNAVAILABLE');
      expect(
        result.items.some((item) => item.id === fixture.exception.id),
      ).toBe(true);
      expect(JSON.stringify(result)).not.toContain('PRIVATE');
    });
    it('QA retries a genuine parcel-limit manual review after Ops requests reevaluation', async () => {
      const { order, exception } = await failedOrder(
        'MANUAL_REVIEW',
        'PARCEL_LIMIT',
      );
      await owner.order.update({
        where: { id: order.id },
        data: { holdReason: 'PARCEL_LIMIT' },
      });
      const detail = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(detail.canRetry).toBe(true);
      await expect(
        service.command(context(), exception.id, {
          operationId: randomUUID(),
          expectedVersion: exception.version,
          kind: 'RETRY',
          note: 'Warehouse availability was corrected; reevaluate allocation',
        }),
      ).resolves.toMatchObject({ outcome: 'QUEUED' });
      const queued = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(queued.canRetry).toBe(false);
      expect(queued.canResolve).toBe(false);
      await expect(
        service.command(context(), exception.id, {
          operationId: randomUUID(),
          expectedVersion: queued.version,
          kind: 'RESOLVE',
          note: 'Allocation is still pending',
        }),
      ).rejects.toMatchObject({ code: 'OPERATIONS.BUSINESS_UNRESOLVED' });
    });
    it.each(['CANCEL_PENDING', 'SELLER_SUSPENDED', 'UNRECOGNIZED_HOLD'])(
      'does not offer order retry for unsupported hold %s',
      async (holdReason) => {
        const { order, exception } = await failedOrder('MANUAL_REVIEW');
        await owner.order.update({
          where: { id: order.id },
          data: { holdReason },
        });
        const detail = await service.detail(
          context('OPS_DISPATCHER', 'exception.read'),
          exception.id,
        );
        expect(detail.canRetry).toBe(false);
        await expect(
          service.command(context(), exception.id, {
            operationId: randomUUID(),
            expectedVersion: exception.version,
            kind: 'RETRY',
            note: 'Must not bypass a business hold',
          }),
        ).rejects.toThrow();
        expect(
          (await owner.order.findUniqueOrThrow({ where: { id: order.id } }))
            .holdReason,
        ).toBe(holdReason);
      },
    );
    it('retains stage-specific queue failures on an existing investigation after a retry', async () => {
      const { order, exception } = await failedOrder();
      const normalizationOperation = randomUUID();
      const normalizationFailure = createHash('sha256')
        .update(
          JSON.stringify([
            'q.order.normalize',
            `ops-${normalizationOperation}`,
          ]),
        )
        .digest('hex');
      await service.command(context(), exception.id, {
        operationId: normalizationOperation,
        expectedVersion: exception.version,
        kind: 'RETRY',
        note: 'Initial dependency restored',
      });
      const scan = async (kind: string, fingerprint: string) =>
        worker.withSystemJobContext(
          'exception_collect',
          'exception.create',
          (tx) =>
            tx.$queryRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify([{ fingerprint, kind, state: 'FAILED', tenantId, sourceId: order.id }])}::jsonb)`,
        );
      // The failure belongs to the actual relayed retry, not an arbitrary retained job.
      await scan('NORMALIZE', normalizationFailure);
      let detail = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(detail.canRetry).toBe(true);
      await service.command(context(), exception.id, {
        operationId: randomUUID(),
        expectedVersion: detail.version,
        kind: 'RETRY',
        note: 'Normalization infrastructure recovered again',
      });
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'VALIDATED', holdReason: null },
      });
      await scan('ALLOCATE', 'b'.repeat(64));
      // Retained failures from the previous phase cannot hide the current failure.
      await scan('NORMALIZE', normalizationFailure);
      detail = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(detail.canRetry).toBe(true);
      expect(detail.canResolve).toBe(false);
      const version = detail.version;
      await scan('ALLOCATE', 'b'.repeat(64));
      detail = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(detail.version).toBe(version);
      await expect(
        service.command(context(), exception.id, {
          operationId: randomUUID(),
          expectedVersion: detail.version,
          kind: 'RETRY',
          note: 'Allocation infrastructure recovered',
        }),
      ).resolves.toMatchObject({ outcome: 'QUEUED' });
      expect(
        await owner.operationalException.count({
          where: { aggregateType: 'order', aggregateId: order.id },
        }),
      ).toBe(1);
    });
    it('QA rereview rejects a fresh retry while its previous queued attempt has not run', async () => {
      const { order, exception } = await failedOrder('VALIDATED');
      await owner.order.update({
        where: { id: order.id },
        data: { holdReason: null },
      });
      await worker.withSystemJobContext(
        'exception_collect',
        'exception.create',
        (tx) =>
          tx.$queryRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify([{ fingerprint: 'e'.repeat(64), kind: 'ALLOCATE', state: 'FAILED', tenantId, sourceId: order.id }])}::jsonb)`,
      );
      const before = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(before.canRetry).toBe(true);
      await service.command(context(), exception.id, {
        operationId: randomUUID(),
        expectedVersion: before.version,
        kind: 'RETRY',
        note: 'One failed allocation attempt is recovered',
      });
      // No relay/worker/collector runs between these two distinct requests.
      const after = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      let secondError: unknown;
      try {
        await service.command(context(), exception.id, {
          operationId: randomUUID(),
          expectedVersion: after.version,
          kind: 'RETRY',
          note: 'A second click before the first queued attempt starts',
        });
      } catch (error) {
        secondError = error;
      }
      const pendingIntents = await owner.outboxEvent.count({
        where: {
          aggregateId: exception.id,
          type: 'operations.retry_requested',
          status: 'PENDING',
        },
      });
      expect({
        canRetry: after.canRetry,
        rejectedSecond: secondError !== undefined,
        pendingIntents,
      }).toEqual({ canRetry: false, rejectedSecond: true, pendingIntents: 1 });
    });
    const retryFingerprint = (operationId: string) =>
      createHash('sha256')
        .update(JSON.stringify(['q.order.allocate', `ops-${operationId}`]))
        .digest('hex');
    async function observeAllocation(
      orderId: string,
      fingerprint: string,
      state: 'FAILED' | 'COMPLETED',
      finishedAt?: string,
    ) {
      await worker.withSystemJobContext(
        'exception_collect',
        'exception.create',
        (tx) =>
          tx.$queryRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify(
            [
              {
                fingerprint,
                kind: 'ALLOCATE',
                state,
                tenantId,
                sourceId: orderId,
                finishedAt,
              },
            ],
          )}::jsonb)`,
      );
    }
    it('re-enables recovery only for the failed queued attempt and preserves operation replay', async () => {
      const { order, exception } = await failedOrder('VALIDATED');
      await owner.order.update({
        where: { id: order.id },
        data: { holdReason: null },
      });
      await observeAllocation(order.id, 'a'.repeat(64), 'FAILED');
      const before = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      const operationId = randomUUID();
      const command = {
        operationId,
        expectedVersion: before.version,
        kind: 'RETRY' as const,
        note: 'Recover failed allocation',
      };
      const queued = await service.command(context(), exception.id, command);

      await observeAllocation(order.id, 'a'.repeat(64), 'FAILED');
      await observeAllocation(order.id, 'b'.repeat(64), 'FAILED');
      expect(
        (
          await service.detail(
            context('OPS_DISPATCHER', 'exception.read'),
            exception.id,
          )
        ).canRetry,
      ).toBe(false);
      await expect(
        service.command(context(), exception.id, command),
      ).resolves.toEqual(queued);

      await observeAllocation(
        order.id,
        retryFingerprint(operationId),
        'FAILED',
      );
      const failedAgain = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(failedAgain.canRetry).toBe(true);
      await service.command(context(), exception.id, {
        ...command,
        operationId: randomUUID(),
        expectedVersion: failedAgain.version,
      });
      await observeAllocation(
        order.id,
        retryFingerprint(operationId),
        'FAILED',
      );
      expect(
        (
          await service.detail(
            context('OPS_DISPATCHER', 'exception.read'),
            exception.id,
          )
        ).canRetry,
      ).toBe(false);
    });
    it.each([undefined, 1000, -10000])(
      'keeps completed recovery closed to retained failures with finish offset %s',
      async (finishOffset) => {
        const { order, exception } = await failedOrder('VALIDATED');
        await owner.order.update({
          where: { id: order.id },
          data: { holdReason: null },
        });
        await observeAllocation(order.id, 'c'.repeat(64), 'FAILED');
        const before = await service.detail(
          context('OPS_DISPATCHER', 'exception.read'),
          exception.id,
        );
        const operationId = randomUUID();
        await service.command(context(), exception.id, {
          operationId,
          expectedVersion: before.version,
          kind: 'RETRY',
          note: 'Recover failed allocation',
        });
        const attempt = await owner.exceptionOperation.findUniqueOrThrow({
          where: {
            exceptionId_operationId: { exceptionId: exception.id, operationId },
          },
        });
        await owner.order.update({
          where: { id: order.id },
          data: { status: 'BACKORDER' },
        });
        const completionTime =
          finishOffset === undefined
            ? undefined
            : new Date(
                attempt.createdAt.getTime() + finishOffset,
              ).toISOString();
        await observeAllocation(
          order.id,
          retryFingerprint(operationId),
          'COMPLETED',
          completionTime,
        );
        await observeAllocation(
          order.id,
          'c'.repeat(64),
          'FAILED',
          new Date(
            attempt.createdAt.getTime() + (finishOffset ?? 0) - 1,
          ).toISOString(),
        );
        expect(
          (
            await service.detail(
              context('OPS_DISPATCHER', 'exception.read'),
              exception.id,
            )
          ).canRetry,
        ).toBe(false);
        const freshTime = new Date(
          attempt.createdAt.getTime() + (finishOffset ?? 0) + 1,
        ).toISOString();
        await observeAllocation(order.id, 'd'.repeat(64), 'FAILED', freshTime);
        expect(
          (
            await service.detail(
              context('OPS_DISPATCHER', 'exception.read'),
              exception.id,
            )
          ).canRetry,
        ).toBe(true);
        // Retained completion of the earlier retry must not erase a newer job failure.
        await observeAllocation(
          order.id,
          retryFingerprint(operationId),
          'COMPLETED',
          completionTime,
        );
        expect(
          (
            await service.detail(
              context('OPS_DISPATCHER', 'exception.read'),
              exception.id,
            )
          ).canRetry,
        ).toBe(true);
      },
    );
    async function reviewDispatchSnapshot(
      packingVersion: number,
      carrierId: string,
      serviceId: string,
      accountId: string,
      withFallback: boolean,
    ) {
      const first = {
        accountId,
        carrierId,
        carrierCode: 'SYNTHETIC',
        serviceId,
        serviceCode: 'ROAD',
        purchaseVnd: '8000',
        rateCardId: randomUUID(),
        rateCardVersion: 1,
        chargeableWeightG: 100,
      };
      const candidates = [first];
      if (withFallback) {
        const carrier = await owner.carrier.create({
          data: { code: randomUUID(), name: 'Synthetic fallback carrier' },
        });
        const fallbackService = await owner.carrierService.create({
          data: {
            carrierId: carrier.id,
            code: 'ROAD',
            name: 'Synthetic fallback service',
            transportMode: 'ROAD',
            volumetricDivisor: 6000,
          },
        });
        const account = await owner.carrierAccount.create({
          data: {
            warehouseId,
            carrierId: carrier.id,
            environment: 'SANDBOX',
            authType: 'API_TOKEN',
            encryptedCredentials: { synthetic: true },
            maskedPreview: 'synthetic',
            pickupMapping: {},
            status: 'CONNECTED',
            keyVersion: 'synthetic',
          },
        });
        candidates.push({
          ...first,
          accountId: account.id,
          carrierId: carrier.id,
          serviceId: fallbackService.id,
          rateCardId: randomUUID(),
        });
      }
      return {
        version: 1,
        packingVersion,
        contractId: randomUUID(),
        freightTariffId: randomUUID(),
        freightLineId: randomUUID(),
        sellerFeeVnd: '10000',
        codVnd: '0',
        declaredValueVnd: '0',
        environment: 'SANDBOX',
        candidates,
        ruleId: null,
        ruleVersion: null,
      };
    }
    async function reviewDispatchFixture(withFallback: boolean) {
      const fixture = await carrierFailure(withFallback);
      const repository = new DispatchRepository(worker);
      const job = { tenantId, packageId: fixture.packing.id };
      const verifyingLease = await repository.claim(job);
      if (!verifyingLease)
        throw new Error('Synthetic failed dispatch must be claimable.');
      // Feed verified ABSENT evidence through the real gateway before retry/fallback.
      await repository.absent(
        job,
        verifyingLease,
        'SYNTHETIC.REFERENCE_ABSENT',
      );
      const retryLease = await repository.claim(job);
      if (!retryLease)
        throw new Error('Verified-absent dispatch must be retryable.');
      return { ...fixture, repository, job, retryLease };
    }
    it('QA rereview retains one investigation when an assigned shipment fails again', async () => {
      const fixture = await reviewDispatchFixture(false);
      await service.command(context(), fixture.exception.id, {
        operationId: randomUUID(),
        expectedVersion: 1,
        kind: 'ASSIGN',
        assignedToPlatformUserId: actors.OPS_DISPATCHER,
        note: 'Investigate this failed booking',
      });
      await fixture.repository.failure(
        fixture.job,
        fixture.retryLease,
        'DISPATCH.UNKNOWN',
        null,
      );
      const investigations = await owner.operationalException.findMany({
        where: {
          aggregateType: 'shipment',
          aggregateId: fixture.shipment.id,
          status: { not: 'RESOLVED' },
        },
        select: { id: true, status: true, reasonCode: true },
      });
      expect(investigations).toEqual([
        {
          id: fixture.exception.id,
          status: 'ASSIGNED',
          reasonCode: 'DISPATCH.UNKNOWN',
        },
      ]);
    });
    it('QA rereview resolves the original shipment investigation after verified absence and successful fallback', async () => {
      const fixture = await reviewDispatchFixture(true);
      await fixture.repository.failure(
        fixture.job,
        fixture.retryLease,
        'DISPATCH.DEFINITE_REJECTION',
        null,
      );
      const replacement = await owner.shipment.findFirstOrThrow({
        where: { fulfillmentOrderId: fixture.child.id, active: true },
      });
      expect(replacement.id).not.toBe(fixture.shipment.id);
      expect(
        (
          await owner.shipment.findUniqueOrThrow({
            where: { id: fixture.shipment.id },
          })
        ).active,
      ).toBe(false);
      // Same external-success fixture boundary used by the existing completed-label case;
      // this tests resolution, and does not invoke or claim to verify freight posting.
      await owner.shipment.update({
        where: { id: replacement.id },
        data: {
          bookingState: 'CONFIRMED',
          status: 'LABEL_CREATED',
          trackingNumber: 'synthetic-fallback-' + randomUUID(),
          labelUrl: 'https://example.test/synthetic-fallback.pdf',
        },
      });
      await owner.fulfillmentOrder.update({
        where: { id: fixture.child.id },
        data: { status: 'LABEL_CREATED' },
      });
      expect(
        await owner.shipment.count({
          where: { fulfillmentOrderId: fixture.child.id, active: true },
        }),
      ).toBe(1);
      const detail = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        fixture.exception.id,
      );
      expect(detail.canResolve).toBe(true);
      await expect(
        service.command(context(), fixture.exception.id, {
          operationId: randomUUID(),
          expectedVersion: detail.version,
          kind: 'RESOLVE',
          note: 'Original reference absent; fallback label confirmed on the same parcel',
        }),
      ).resolves.toMatchObject({ status: 'RESOLVED' });
    });
    it('does not let completion of an older queue-origin phase overwrite the current failure', async () => {
      const { order, exception } = await failedOrder('VALIDATED');
      await owner.order.update({
        where: { id: order.id },
        data: { holdReason: null },
      });
      await owner.operationalException.update({
        where: { id: exception.id },
        data: {
          sourceKey: 'queue:' + 'c'.repeat(64),
          reasonCode: 'QUEUE.FAILED',
          evidenceRefs: { queueKind: 'NORMALIZE', queueState: 'FAILED' },
        },
      });
      const scan = async (kind: string, state: string, fingerprint: string) =>
        worker.withSystemJobContext(
          'exception_collect',
          'exception.create',
          (tx) =>
            tx.$queryRaw`SELECT public.orca_operations_collect_jobs(${JSON.stringify([{ kind, state, fingerprint, tenantId, sourceId: order.id }])}::jsonb)`,
        );
      await scan('ALLOCATE', 'FAILED', 'd'.repeat(64));
      const before = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(before.canRetry).toBe(true);
      await scan('NORMALIZE', 'COMPLETED', 'c'.repeat(64));
      const after = await service.detail(
        context('OPS_DISPATCHER', 'exception.read'),
        exception.id,
      );
      expect(after.canRetry).toBe(true);
      expect(after.canResolve).toBe(false);
      expect(after.version).toBe(before.version);
    });
  },
);
