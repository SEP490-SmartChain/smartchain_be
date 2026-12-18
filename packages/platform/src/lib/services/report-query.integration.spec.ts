import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ReportQueryService } from './report-query.service';

const enabled = Boolean(process.env['BILLING_TEST_APP_URL']);
const sellerA = '00000100-0000-0000-0000-000000000001',
  sellerB = '00000100-0000-0000-0000-000000000002';
const warehouseA = '00000400-0000-0000-0000-000000000001',
  warehouseB = '00000400-0000-0000-0000-000000000002';
function seller(
  action: OrcaDatabaseContext['action'] = 'report_seller.read',
  staff = false,
): OrcaDatabaseContext {
  return {
    actorScope: 'TENANT',
    tenantId: sellerA,
    sellerUserId: staff
      ? '00000200-0000-0000-0000-000000000002'
      : '00000200-0000-0000-0000-000000000001',
    action,
  };
}
function platform(
  action: OrcaDatabaseContext['action'],
  role: 'admin' | 'manager' | 'accountant' | 'staff' | 'ops',
  warehouseId?: string,
): OrcaDatabaseContext {
  const ids = {
    admin: '1',
    ops: '2',
    manager: '3',
    staff: '4',
    accountant: '5',
  };
  return {
    actorScope: 'PLATFORM',
    platformUserId: `00000300-0000-0000-0000-00000000000${ids[role]}`,
    action,
    ...(warehouseId ? { warehouseId } : {}),
  };
}
function safeUrl(key: string): string {
  const value = process.env[key];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    new URL(value).hostname !== '127.0.0.1' ||
    !new URL(value).pathname.endsWith('_test')
  )
    throw new Error('Disposable loopback database required.');
  return value;
}
(enabled ? describe : describe.skip)(
  'SS-1029 actual PostgreSQL report scope',
  () => {
    let app: PrismaService, owner: PrismaClient, reports: ReportQueryService;
    beforeAll(async () => {
      app = new PrismaService({
        datasources: { db: { url: safeUrl('BILLING_TEST_APP_URL') } },
      });
      owner = new PrismaClient({
        datasources: { db: { url: safeUrl('BILLING_TEST_OWNER_URL') } },
      });
      reports = new ReportQueryService(app, {
        now: () => new Date('2026-10-22T00:00:00Z'),
      });
      // The base invariant suite intentionally revoked this fixture's assignment.
      // Give this suite a new active grant; never weaken the revocation assertion.
      if (
        !(await owner.platformUserWarehouse.findFirst({
          where: {
            platformUserId: '00000300-0000-0000-0000-000000000003',
            warehouseId: warehouseA,
            revokedAt: null,
          },
        }))
      )
        await owner.platformUserWarehouse.create({
          data: {
            platformUserId: '00000300-0000-0000-0000-000000000003',
            warehouseId: warehouseA,
          },
        });
    });
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    const metric = (
      view: Awaited<ReturnType<ReportQueryService['view']>>,
      key: string,
    ) =>
      view.sections.flatMap((row) => row.metrics).find((row) => row.key === key)
        ?.value;
    it('aggregates only the authenticated seller while excluding Staff financial fields', async () => {
      const source = await owner.inventoryStock.aggregate({
        where: { tenantId: sellerA },
        _sum: { onHandQty: true },
      });
      const result = await reports.view(
        'seller',
        seller('report_seller.read', true),
        {},
      );
      expect(metric(result, 'onHand')).toBe(String(source._sum.onHandQty));
      expect(result.sections.map((row) => row.id)).toEqual(['orders', 'stock']);
      expect(JSON.stringify(result)).not.toContain('VND');
    });
    it('rejects a foreign seller on a valid authenticated user identity', async () => {
      await expect(
        reports.view('seller', { ...seller(), tenantId: sellerB }, {}),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    });
    it('uses Vietnam business date at the UTC evening boundary for expiry SQL', async () => {
      const [row] = await app.withOrcaActor(
        seller(),
        (tx) =>
          tx.$queryRaw<
            { business_date: string }[]
          >`SELECT to_char(${new Date('2026-10-21T18:00:00Z')} AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS business_date`,
      );
      expect(row?.business_date).toBe('2026-10-22');
    });
    it('restricts Manager metrics to a live assigned warehouse, including stock of both sellers there', async () => {
      const source = await owner.inventoryStock.aggregate({
        where: { warehouseId: warehouseA },
        _sum: { onHandQty: true },
      });
      const result = await reports.view(
        'inventory',
        platform('report_inventory.read', 'manager', warehouseA),
        { warehouseId: warehouseA },
      );
      expect(metric(result, 'onHand')).toBe(String(source._sum.onHandQty));
      await expect(
        reports.view(
          'inventory',
          platform('report_inventory.read', 'manager', warehouseB),
          { warehouseId: warehouseB },
        ),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    });
    it('returns only assigned warehouse options and does not grant Warehouse Staff reports', async () => {
      const result = await reports.options(
        platform('report_options.read', 'manager'),
      );
      expect(result.warehouses.map((row) => row.id)).toEqual([warehouseA]);
      expect(result.views).toEqual(['warehouse', 'inventory', 'logs']);
      await expect(
        reports.options(platform('report_options.read', 'staff')),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    });
    it('rechecks revoked warehouse assignment from the database', async () => {
      const assignment = await owner.platformUserWarehouse.findFirstOrThrow({
        where: {
          platformUserId: '00000300-0000-0000-0000-000000000003',
          warehouseId: warehouseA,
          revokedAt: null,
        },
      });
      await owner.platformUserWarehouse.update({
        where: { id: assignment.id },
        data: { revokedAt: new Date() },
      });
      try {
        await expect(
          reports.view(
            'warehouse',
            platform('report_warehouse.read', 'manager', warehouseA),
            { warehouseId: warehouseA },
          ),
        ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      } finally {
        await owner.platformUserWarehouse.create({
          data: {
            platformUserId: '00000300-0000-0000-0000-000000000003',
            warehouseId: warehouseA,
          },
        });
      }
    });
    it('does not turn any reporting action into a stock or financial write', async () => {
      const updated = await app.withOrcaActor(
        seller(),
        (tx) =>
          tx.$executeRaw`UPDATE inventory_stocks SET on_hand_qty=999 WHERE id='00000700-0000-0000-0000-000000000001'::uuid`,
      );
      expect(updated).toBe(0);
      const ledger = await app.withOrcaActor(
        seller('report_seller.read', true),
        (tx) => tx.sellerLedgerEntry.findMany(),
      );
      expect(ledger).toEqual([]);
      expect(await owner.sellerLedgerEntry.count()).toBeGreaterThan(0);
    });
    it('keeps an empty carrier denominator unknown and does not grant Ops financial analytics', async () => {
      const result = await reports.view(
        'carriers',
        platform('report_carriers.read', 'admin'),
        {},
      );
      expect(metric(result, 'deliveryRate')).toBeNull();
      await expect(
        reports.view('finance', platform('report_finance.read', 'ops'), {}),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    });
    async function seedBookings(
      environment: 'PRODUCTION' | 'SANDBOX',
      date: string,
    ): Promise<string> {
      // Reserve this report date for the immutable packing fixture. The
      // disposable database runner removes the rows with the database.
      const at = new Date(date);
      return owner.$transaction(async (tx) => {
        const carrier = await tx.carrier.create({
          data: {
            code: `SS1029-${environment}`,
            name: 'Synthetic report carrier',
          },
        });
        const service = await tx.carrierService.create({
          data: {
            carrierId: carrier.id,
            code: 'PAIR',
            name: 'Synthetic',
            transportMode: 'ROAD',
            volumetricDivisor: 6000,
          },
        });
        const account = await tx.carrierAccount.create({
          data: {
            carrierId: carrier.id,
            warehouseId: warehouseA,
            environment,
            authType: 'API_TOKEN',
            encryptedCredentials: {},
            maskedPreview: 'synthetic',
            pickupMapping: {},
            status: 'CONNECTED',
            keyVersion: 'TEST',
          },
        });
        const order = await tx.order.create({
          data: {
            tenantId: sellerA,
            externalOrderCode: `SS1029-PAIR-${environment}`,
            sourceChannel: 'TEST',
            recipientName: 'Synthetic',
            recipientPhone: '0000000000',
            recipientAddress: 'Synthetic',
            toProvinceCode: 'TEST',
            toWardCode: 'TEST',
            declaredValue: 0,
            codAmount: 0,
            totalAmount: 0,
            customerShippingFee: 0,
            shippingFeePayer: 'SENDER',
            createdAt: at,
          },
        });
        for (const [index, prices] of [
          { sell: '9007199254740993', cost: '9007199254740000' },
          { sell: '100000', cost: null },
          { sell: null, cost: '3000' },
        ].entries()) {
          const parcel = await tx.fulfillmentOrder.create({
            data: {
              tenantId: sellerA,
              parentOrderId: order.id,
              warehouseId: warehouseA,
              sequenceNo: index + 1,
              codAmount: 0,
              chargeableWeightG: 10,
              status: 'PICKED',
              createdAt: at,
            },
          });
          const packing = await tx.packingRecord.create({
            data: {
              tenantId: sellerA,
              fulfillmentOrderId: parcel.id,
              warehouseId: warehouseA,
              contentVerifiedAt: at,
              packedAt: at,
              actualWeightG: 10,
              actualLengthCm: 10,
              actualWidthCm: 10,
              actualHeightCm: 10,
              packedByPlatformUserId: '00000300-0000-0000-0000-000000000004',
            },
          });
          await tx.fulfillmentOrder.update({
            where: { id: parcel.id },
            data: { status: 'PACKED' },
          });
          await tx.shipment.create({
            data: {
              tenantId: sellerA,
              fulfillmentOrderId: parcel.id,
              warehouseId: warehouseA,
              carrierId: carrier.id,
              serviceId: service.id,
              carrierAccountId: account.id,
              packingRecordId: packing.id,
              chargeableWeightG: 10,
              shippingFee: 0,
              status:
                ['DELIVERED', 'RETURNED', 'LABEL_CREATED'][index] ??
                'LABEL_CREATED',
              bookingState: 'CONFIRMED',
              bookingRef: `SS1029-PAIR-${environment}-${index}`,
              codAmountVnd: 0,
              ratingSnapshot: { schemaVersion: 1 },
              dispatchSnapshot: { schemaVersion: 1 },
              sellerFreightSnapshotVnd: prices.sell,
              reconciledCostVnd: prices.cost,
              createdAt: at,
            },
          });
        }
        return carrier.id;
      });
    }

    describe('confirmed carrier bookings', () => {
      let sandboxId: string;
      beforeAll(async () => {
        await seedBookings('PRODUCTION', '2026-09-01T00:00:00Z');
        sandboxId = await seedBookings('SANDBOX', '2026-09-01T17:00:00Z');
      });

      it('keeps sandbox parcels out of production metrics when both match', async () => {
        const result = await reports.view(
          'carriers',
          platform('report_carriers.read', 'admin'),
          { from: '2026-09-01', to: '2026-09-02' },
        );
        expect(metric(result, 'parcels')).toBe('3');
        expect(metric(result, 'deliveryRate')).toBe('50.00');
        expect(result).not.toHaveProperty('sandboxPreview');
        expect(JSON.stringify(result)).not.toContain(sandboxId);
      });

      it('returns a separate preview when only sandbox bookings match the Admin business date', async () => {
        const dates = { from: '2026-09-02', to: '2026-09-02' };
        const result = await reports.view(
          'carriers',
          platform('report_carriers.read', 'admin'),
          dates,
        );
        expect(metric(result, 'parcels')).toBe('0');
        expect(metric(result, 'deliveryRate')).toBeNull();
        expect(result.sections[0]?.groups).toEqual([]);
        expect(result).toMatchObject({
          sandboxPreview: {
            id: 'carriers',
            metrics: expect.arrayContaining([
              expect.objectContaining({ key: 'parcels', value: '3' }),
              expect.objectContaining({ key: 'deliveryRate', value: '50.00' }),
            ]),
            groups: expect.arrayContaining([
              { key: sandboxId + ':DELIVERED', value: '1' },
            ]),
          },
        });
        const empty = await reports.view(
          'carriers',
          platform('report_carriers.read', 'admin', warehouseB),
          { ...dates, warehouseId: warehouseB },
        );
        expect(empty).not.toHaveProperty('sandboxPreview');
        await expect(
          reports.view(
            'carriers',
            platform('report_carriers.read', 'ops', warehouseB),
            { ...dates, warehouseId: warehouseB },
          ),
        ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      });

      it('pairs reconciled seller freight and actual cost on the same bookings with partial and missing prices', async () => {
        const result = await reports.view(
          'finance',
          platform('report_finance.read', 'accountant', warehouseA),
          { from: '2026-09-01', to: '2026-09-01', warehouseId: warehouseA },
        );
        expect(metric(result, 'sellerFreight')).toBe('9007199254840993');
        expect(metric(result, 'reconciledSellerFreight')).toBe(
          '9007199254740993',
        );
        expect(metric(result, 'actualCost')).toBe('9007199254740000');
        expect(metric(result, 'actualMargin')).toBe('993');
        expect(metric(result, 'reconciledCoverage')).toBe('1');
        expect(
          result.sections.find((row) => row.id === 'freight')?.status,
        ).toBe('PARTIAL');

        const empty = await reports.view(
          'finance',
          platform('report_finance.read', 'accountant', warehouseB),
          { from: '2026-09-01', to: '2026-09-01', warehouseId: warehouseB },
        );
        expect(metric(empty, 'reconciledSellerFreight')).toBeNull();
        expect(metric(empty, 'actualCost')).toBeNull();
        expect(metric(empty, 'actualMargin')).toBeNull();
      });
    });
    it('keeps missing SLA evidence unknown while reporting real completed-work counts', async () => {
      const result = await reports.view(
        'warehouse',
        platform('report_warehouse.read', 'manager', warehouseA),
        { warehouseId: warehouseA },
      );
      expect(result.sections.find((row) => row.id === 'sla')).toMatchObject({
        status: 'UNAVAILABLE',
      });
      expect(metric(result, 'onTimeHandover')).toBeNull();
      expect(metric(result, 'handedParcels')).toBe('0');
    });
    it('rejects seller and Accountant access to the Admin audit action', async () => {
      await expect(
        reports.authorize(seller('report_audit.read')),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      await expect(
        reports.authorize(platform('report_audit.read', 'accountant')),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      await expect(
        reports.authorize(platform('report_audit.read', 'admin')),
      ).resolves.toBeUndefined();
    });
    it('reads failed outbox evidence without returning payloads or granting a retry write', async () => {
      const event = await owner.outboxEvent.create({
        data: {
          tenantId: sellerA,
          warehouseId: warehouseA,
          ownerScope: 'TENANT',
          aggregateType: 'ReportFixture',
          aggregateId: sellerA,
          type: 'report.synthetic',
          status: 'FAILED',
          attempts: 2,
          payload: { password: 'never-return-this' },
        },
      });
      try {
        const context = platform('report_health.read', 'admin');
        const result = await reports.integration(context);
        expect(
          result.find((row) => row.id === 'outboxErrors')?.evidence,
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: event.id,
              businessId: sellerA,
              state: 'FAILED',
              attempts: 2,
              nextAttemptAt: null,
            }),
          ]),
        );
        expect(JSON.stringify(result)).not.toMatch(
          /never-return-this|password|payload/,
        );
        const writes = await app.withOrcaActor(
          context,
          (tx) =>
            tx.$executeRaw`UPDATE outbox_events SET status='PENDING' WHERE id=${event.id}::uuid`,
        );
        expect(writes).toBe(0);
        await expect(
          reports.integration(seller('report_health.read')),
        ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      } finally {
        await owner.outboxEvent.delete({ where: { id: event.id } });
      }
    });
    it('shows scoped webhook retry/exhaustion and recorded DLQ without secrets or cross-warehouse references', async () => {
      const endpoint = await owner.webhookEndpoint.create({
        data: {
          tenantId: sellerA,
          url: 'https://synthetic.example.test/callback',
          secret: 'private-synthetic-secret',
          eventTypes: ['report.synthetic'],
        },
      });
      const eventIds: string[] = [];
      const job = await owner.jobExecution.create({
        data: {
          tenantId: sellerA,
          queueName: 'ss1029-fixture',
          jobId: 'synthetic-test',
          status: 'DLQ',
          attempts: 5,
          startedAt: new Date('2026-10-22T00:00:00Z'),
          error: 'private-raw-error',
        },
      });
      try {
        for (const warehouseId of [warehouseA, warehouseB]) {
          const event = await owner.outboxEvent.create({
            data: {
              tenantId: sellerA,
              ownerScope: 'TENANT',
              warehouseId,
              aggregateType: 'ReportFixture',
              aggregateId: warehouseId,
              type: 'report.synthetic',
              payload: { password: 'private-payload' },
            },
          });
          eventIds.push(event.id);
          await owner.webhookDelivery.create({
            data: {
              tenantId: sellerA,
              endpointId: endpoint.id,
              eventId: event.id,
              status: 'EXHAUSTED',
              attempts: 5,
              lastError: 'private-raw-error',
            },
          });
        }
        const admin = await reports.integration(
          platform('report_health.read', 'admin'),
        );
        expect(
          admin.find((row) => row.id === 'recordedJobs')?.metrics[0]?.value,
        ).toBe('1');
        expect(
          admin.find((row) => row.id === 'webhookErrors')?.evidence,
        ).toHaveLength(2);
        const ops = await reports.integration(
          platform('report_health.read', 'ops'),
        );
        expect(ops.find((row) => row.id === 'webhookErrors')?.evidence).toEqual(
          [
            expect.objectContaining({
              businessId: warehouseA,
              state: 'EXHAUSTED',
              attempts: 5,
            }),
          ],
        );
        expect(JSON.stringify(admin)).not.toMatch(
          /private-|synthetic.example.test|payload|secret|lastError/,
        );
        expect(
          await app.withOrcaActor(
            platform('report_health.read', 'admin'),
            (tx) =>
              tx.$executeRaw`UPDATE webhook_deliveries SET attempts=0 WHERE endpoint_id=${endpoint.id}::uuid`,
          ),
        ).toBe(0);
      } finally {
        await owner.webhookDelivery.deleteMany({
          where: { endpointId: endpoint.id },
        });
        await owner.outboxEvent.deleteMany({ where: { id: { in: eventIds } } });
        await owner.webhookEndpoint.delete({ where: { id: endpoint.id } });
        await owner.jobExecution.delete({ where: { id: job.id } });
      }
    });
  },
);
