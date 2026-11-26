import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { S3Client, CreateBucketCommand } from '@aws-sdk/client-s3';
import { PrismaClient } from '@prisma/client';

import {
  PrismaService,
  type OrcaDatabaseContext,
  type OrcaPlatformRlsContext,
  type OrcaRlsContext,
} from '@orca/db';
import {
  BillingClock,
  LedgerFacade,
  MonthlyInvoiceService,
} from '@orca/billing';
import {
  ClaimCreditService,
  ClaimEvidenceTaskService,
  ClaimsService,
} from '@orca/reconciliation';
import { ReturnWorkflowService } from '@orca/inventory';
import { EvidenceStorage } from '@orca/shared';
import { UploadModule } from '@orca/uploads';

import {
  seedFinanceSeller,
  REHEARSAL_ACCOUNTANT,
} from '../billing/finance-rehearsal.fixture';

const admin = '00000300-0000-0000-0000-000000000001';
const ops = '00000300-0000-0000-0000-000000000002';
const manager = '00000300-0000-0000-0000-000000000003';
const warehouseStaff = '00000300-0000-0000-0000-000000000004';
const accountant = '00000300-0000-0000-0000-000000000005';
type Result = {
  id: string;
  status: string;
  version: number;
  approvedAmountVnd: string | null;
};

function platformTaskContext(
  platformUserId: string,
  action: OrcaDatabaseContext['action'],
  warehouseId?: string,
): OrcaDatabaseContext {
  return {
    actorScope: 'PLATFORM',
    platformUserId,
    action,
    ...(warehouseId ? { warehouseId } : {}),
  };
}

function sellerTaskContext(
  tenantId: string,
  sellerUserId: string,
  action: OrcaDatabaseContext['action'],
): OrcaDatabaseContext {
  return { actorScope: 'TENANT', tenantId, sellerUserId, action };
}

function url(key: string): string {
  const value = process.env[key];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Claims require disposable runner');
  const parsed = new URL(value);
  if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/orca_test')
    throw new Error('Claims refuse project databases');
  return value;
}
(process.env['CLAIMS_TEST_APP_URL'] ? describe : describe.skip)(
  'SS-1314 claim evidence and approved credit with PostgreSQL RLS',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      alternate: PrismaService,
      worker: PrismaService;
    let storageModule: TestingModule,
      storage: EvidenceStorage,
      bucketClient: S3Client;
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: url('CLAIMS_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: url('CLAIMS_TEST_APP_URL') } },
      });
      const alternateUrl = new URL(url('CLAIMS_TEST_APP_URL'));
      alternateUrl.username = 'orca_app';
      alternateUrl.password = 'orca_app';
      alternate = new PrismaService({
        datasources: { db: { url: alternateUrl.toString() } },
      });
      worker = new PrismaService({
        datasources: { db: { url: url('CLAIMS_TEST_WORKER_URL') } },
      });
      const endpoint = process.env['CLAIMS_TEST_STORAGE_ENDPOINT'];
      if (!endpoint || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint))
        throw new Error('Claims require disposable loopback storage');
      const config = new ConfigService({
        S3_ENDPOINT: endpoint,
        S3_PRESIGN_ENDPOINT: endpoint,
        S3_REGION: 'us-east-1',
        S3_BUCKET: 'orca-claims-test',
        S3_ACCESS_KEY: 'synthetic-evidence-test',
        S3_SECRET_KEY: 'synthetic-evidence-secret',
        S3_FORCE_PATH_STYLE: true,
        REDIS_URL: process.env['CLAIMS_TEST_REDIS_URL'],
      });
      storageModule = await Test.createTestingModule({
        imports: [UploadModule],
      })
        .overrideProvider(ConfigService)
        .useValue(config)
        .compile();
      storage = storageModule.get(EvidenceStorage);
      bucketClient = new S3Client({
        endpoint,
        region: 'us-east-1',
        forcePathStyle: true,
        credentials: {
          accessKeyId: 'synthetic-evidence-test',
          secretAccessKey: 'synthetic-evidence-secret',
        },
      });
      await bucketClient.send(
        new CreateBucketCommand({ Bucket: 'orca-claims-test' }),
      );
    });
    afterAll(async () => {
      await storageModule?.close();
      bucketClient?.destroy();
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        alternate?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });
    async function fixture(
      qty = 4,
      cost = '150000',
      cap = '200000',
      qaOptions: Parameters<typeof seedFinanceSeller>[4] & {
        createdAt?: Date;
      } = {},
    ) {
      const seller = await seedFinanceSeller(
        owner,
        'SS1314-' + randomUUID(),
        undefined,
        cap,
        qaOptions,
      );
      const warehouse = await owner.warehouse.create({
        data: {
          code: randomUUID(),
          name: 'Synthetic claims warehouse',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          region: 'NORTH',
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
          cutoffMinute: 1439,
        },
      });
      const assignment = await owner.platformUserWarehouse.create({
        data: { platformUserId: ops, warehouseId: warehouse.id },
      });
      const product = await owner.product.create({
        data: {
          tenantId: seller.tenantId,
          sku: randomUUID(),
          name: 'Synthetic claim item',
          weightG: 10,
          lengthCm: 1,
          widthCm: 1,
          heightCm: 1,
          declaredValue: '150000',
        },
      });
      const order = await owner.order.create({
        data: {
          tenantId: seller.tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'synthetic',
          createdAt: qaOptions.createdAt,
          recipientName: 'Synthetic recipient',
          recipientPhone: '0900000000',
          recipientAddress: 'Synthetic address',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: '200000',
          codAmount: '200000',
          totalAmount: '200000',
          customerShippingFee: '0',
          shippingFeePayer: 'RECIPIENT',
          status: 'VALIDATED',
        },
      });
      const item = await owner.orderItem.create({
        data: {
          tenantId: seller.tenantId,
          orderId: order.id,
          productId: product.id,
          qty,
          unitPrice: '150000',
          declaredCostSnapshotVnd: cost,
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          tenantId: seller.tenantId,
          parentOrderId: order.id,
          warehouseId: warehouse.id,
          sequenceNo: 1,
          codAmount: '200000',
          chargeableWeightG: 10,
          status: 'PACKED',
        },
      });
      const fulfillmentItem = await owner.fulfillmentOrderItem.create({
        data: {
          tenantId: seller.tenantId,
          fulfillmentOrderId: parcel.id,
          productId: product.id,
          qty,
          parentOrderItemId: item.id,
          warehouseId: warehouse.id,
        },
      });
      const sellerContext = (
        action: OrcaRlsContext['action'],
      ): OrcaRlsContext => ({
        actorScope: 'TENANT',
        tenantId: seller.tenantId,
        sellerUserId: seller.seller.userId,
        action,
      });
      const platformContext = (
        actor: string,
        action: OrcaRlsContext['action'],
        scoped = true,
      ): OrcaPlatformRlsContext => ({
        actorScope: 'PLATFORM',
        platformUserId: actor,
        action,
        ...(scoped ? { warehouseId: warehouse.id } : {}),
      });
      return {
        seller,
        warehouse,
        assignment,
        item,
        fulfillmentItem,
        parcel,
        sellerContext,
        platformContext,
      };
    }
    async function command(
      db: PrismaService,
      context: OrcaRlsContext,
      kind: string,
      id: string,
      operation: string,
      payload: Record<string, unknown>,
    ) {
      return db.withOrcaContext(context, async (tx) => {
        const [row] = await tx.$queryRaw<
          { value: Result }[]
        >`SELECT public.orca_claim_command(${kind},${id}::uuid,${operation}::uuid,${JSON.stringify(payload)}::jsonb) AS value`;
        if (!row) throw new Error('Missing claim command result');
        return row.value;
      });
    }
    async function open(
      f: Awaited<ReturnType<typeof fixture>>,
      db = app,
      qty = 2,
    ) {
      const id = randomUUID();
      return command(db, f.sellerContext('claim.create'), 'OPEN', id, id, {
        fulfillmentItemId: f.fulfillmentItem.id,
        affectedQty: qty,
        incidentType: 'DAMAGED',
        note: 'Synthetic parcel damage reported',
      });
    }
    async function photo(
      f: Awaited<ReturnType<typeof fixture>>,
      c: Result,
      db = app,
    ) {
      const id = randomUUID(),
        request = {
          expectedVersion: c.version,
          contentType: 'image/png',
          fileSizeBytes: 64,
          sha256: 'a'.repeat(64),
        };
      const run = (kind: string, action: OrcaRlsContext['action']) =>
        db.withOrcaContext(
          f.sellerContext(action),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation(${kind},${c.id}::uuid,${id}::uuid,${JSON.stringify(request)}::jsonb)`,
        );
      await run('PRESIGN', 'claim_evidence.create');
      // Synthetic verified-storage fixture only; separate service tests verify I/O.
      await run('CONFIRM', 'claim_evidence.update');
      return { ...c, version: c.version + 1 };
    }
    async function investigated(
      f: Awaited<ReturnType<typeof fixture>>,
      liability = 'ORCA_WAREHOUSE',
      db = app,
    ) {
      const c = await photo(f, await open(f, db), db);
      return command(
        db,
        f.platformContext(ops, 'claim_investigation.update'),
        'INVESTIGATE',
        c.id,
        randomUUID(),
        {
          expectedVersion: c.version,
          responsibility: liability,
          complete: true,
          note: 'Synthetic investigation verified the damage',
        },
      );
    }
    const approve = (
      f: Awaited<ReturnType<typeof fixture>>,
      c: Result,
      operation = randomUUID(),
      db = app,
    ) =>
      command(
        db,
        f.platformContext(accountant, 'claim_decision.update', false),
        'APPROVE',
        c.id,
        operation,
        {
          expectedVersion: c.version,
          note: 'Synthetic Accountant reviewed evidence and cap',
        },
      );
    // Independent QA probes: real restricted return request/authorization, committed
    // pick provenance, real image verification, normal investigation/approval/ledger.
    // Transport fixtures represent completed outbound delivery and an active reverse
    // carrier booking; no real carrier or project database is contacted.
    // Parent COD/retail amounts come from the existing synthetic claim fixture;
    // these probes neither reconcile COD nor post any source except CLAIM_CREDIT.
    // Claim money is derived only from the frozen per-item declared cost and cap.
    async function qaPartialReturnFixture() {
      const f = await fixture(4, '150000', '1000000');
      const staff = '00000300-0000-0000-0000-000000000004';
      await owner.platformUserWarehouse.create({
        data: { platformUserId: staff, warehouseId: f.warehouse.id },
      });
      const secondProduct = await owner.product.create({
        data: {
          tenantId: f.seller.tenantId,
          sku: randomUUID(),
          name: 'Synthetic QA non-returned item B',
          weightG: 10,
          lengthCm: 1,
          widthCm: 1,
          heightCm: 1,
          declaredValue: '150000',
        },
      });
      const secondOrderItem = await owner.orderItem.create({
        data: {
          tenantId: f.seller.tenantId,
          orderId: f.parcel.parentOrderId,
          productId: secondProduct.id,
          qty: 4,
          unitPrice: '150000',
          declaredCostSnapshotVnd: '150000',
        },
      });
      const secondItem = await owner.fulfillmentOrderItem.create({
        data: {
          tenantId: f.seller.tenantId,
          fulfillmentOrderId: f.parcel.id,
          warehouseId: f.warehouse.id,
          productId: secondProduct.id,
          qty: 4,
          parentOrderItemId: secondOrderItem.id,
        },
      });
      const sourceFor = async (item: typeof f.fulfillmentItem) => {
        const zone = await owner.warehouseZone.create({
          data: {
            warehouseId: f.warehouse.id,
            code: randomUUID(),
            zoneType: 'STORAGE',
            isActive: true,
          },
        });
        const bin = await owner.binLocation.create({
          data: {
            warehouseId: f.warehouse.id,
            zoneId: zone.id,
            code: randomUUID(),
            barcode: randomUUID(),
            maxWeightG: 1000000n,
            maxVolumeM3: '10',
            isActive: true,
          },
        });
        const lot = await owner.productLot.create({
          data: {
            tenantId: f.seller.tenantId,
            productId: item.productId,
            lotCode: randomUUID(),
            status: 'SELLABLE',
            firstReceivedAt: new Date(),
          },
        });
        const stock = await owner.inventoryStock.create({
          data: {
            tenantId: f.seller.tenantId,
            warehouseId: f.warehouse.id,
            productId: item.productId,
            lotId: lot.id,
            binId: bin.id,
            stockState: 'SELLABLE',
            onHandQty: 6,
            unitWeightG: 10,
            unitVolumeM3: '0.000001',
          },
        });
        const source = await owner.fulfillmentItemLot.create({
          data: {
            tenantId: f.seller.tenantId,
            warehouseId: f.warehouse.id,
            fulfillmentItemId: item.id,
            productId: item.productId,
            lotId: lot.id,
            binId: bin.id,
            stockId: stock.id,
            allocatedQty: 4,
            pickedQty: 4,
            returnedQty: 0,
          },
        });
        const proof = await owner.pickConfirmation.create({
          data: {
            tenantId: f.seller.tenantId,
            warehouseId: f.warehouse.id,
            fulfillmentItemLotId: source.id,
            qty: 4,
            pickedByPlatformUserId: staff,
            pickedAt: new Date(),
            operationKey: randomUUID(),
          },
        });
        await owner.inventoryTransaction.create({
          data: {
            tenantId: f.seller.tenantId,
            warehouseId: f.warehouse.id,
            productId: item.productId,
            stockId: stock.id,
            lotId: lot.id,
            binId: bin.id,
            type: 'PICK',
            onHandDelta: -4,
            reservedDelta: -4,
            onHandAfter: 6,
            reservedAfter: 0,
            refType: 'pick_confirmation',
            refId: proof.id,
            operationKey: randomUUID(),
            actorScope: 'PLATFORM',
            actorPlatformUserId: staff,
          },
        });
        return source;
      };
      const returnedSource = await sourceFor(f.fulfillmentItem);
      await sourceFor(secondItem);
      const carrier = await owner.carrier.create({
        data: {
          code: 'QA-RETURN-' + randomUUID(),
          name: 'Synthetic QA return carrier',
        },
      });
      const carrierService = await owner.carrierService.create({
        data: {
          carrierId: carrier.id,
          code: 'SYNTHETIC',
          name: 'Synthetic QA service',
          transportMode: 'ROAD',
          volumetricDivisor: 6000,
        },
      });
      const account = await owner.carrierAccount.create({
        data: {
          warehouseId: f.warehouse.id,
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
      const packed = await owner.packingRecord.create({
        data: {
          tenantId: f.seller.tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: f.parcel.id,
          contentVerifiedAt: new Date(),
          actualWeightG: 80,
          actualLengthCm: 2,
          actualWidthCm: 2,
          actualHeightCm: 2,
          packedByPlatformUserId: staff,
          packedAt: new Date(),
        },
      });
      await owner.standardShipmentStatus.upsert({
        where: { code: 'QA_RETURN_DELIVERED' },
        create: {
          code: 'QA_RETURN_DELIVERED',
          name: 'Synthetic QA delivered',
          isTerminal: true,
        },
        update: {},
      });
      await owner.shipment.create({
        data: {
          tenantId: f.seller.tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: f.parcel.id,
          carrierId: carrier.id,
          serviceId: carrierService.id,
          carrierAccountId: account.id,
          packingRecordId: packed.id,
          chargeableWeightG: 80,
          shippingFee: 0,
          status: 'QA_RETURN_DELIVERED',
          deliveredAt: new Date(Date.now() - 86400000),
          bookingState: 'COMPLETED',
          active: false,
          trackingNumber: 'QA-OUT-' + randomUUID(),
          codAmountVnd: '200000',
          ratingSnapshot: { synthetic: true },
          dispatchSnapshot: { synthetic: true },
          bookingRef: 'QA-OUT-' + randomUUID(),
        },
      });
      // Booking requires PACKED at insertion; after successful delivery, transport
      // leaves the child DISPATCHED and marks the aggregate parent DELIVERED.
      await owner.fulfillmentOrder.update({
        where: { id: f.parcel.id },
        data: { status: 'DISPATCHED' },
      });
      await owner.order.update({
        where: { id: f.parcel.parentOrderId },
        data: { status: 'DELIVERED' },
      });
      const returns = new ReturnWorkflowService(
        app,
        { now: () => new Date() },
        storage,
      );
      const r = await returns.request(
        {
          operationId: randomUUID(),
          fulfillmentOrderId: f.parcel.id,
          reason: 'Synthetic partial customer return of one A only',
          lines: [{ fulfillmentItemLotId: returnedSource.id, qty: 1 }],
          pickup: {
            name: 'Synthetic QA',
            phone: '0000000000',
            address: 'Synthetic pickup address',
            provinceCode: '01',
            wardCode: '00001',
          },
        },
        {
          actorScope: 'TENANT',
          tenantId: f.seller.tenantId,
          sellerUserId: f.seller.seller.userId,
          action: 'returns.create',
          warehouseId: f.warehouse.id,
        },
      );
      if (r.status === 'REQUESTED')
        await returns.authorize(
          r.id,
          {
            operationId: randomUUID(),
            expectedVersion: 1,
            parcel: { weightG: 10, lengthCm: 1, widthCm: 1, heightCm: 1 },
          },
          f.platformContext(ops, 'returns.update'),
        );
      const reverse = await owner.shipment.create({
        data: {
          tenantId: f.seller.tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: f.parcel.id,
          carrierId: carrier.id,
          serviceId: carrierService.id,
          carrierAccountId: account.id,
          packingRecordId: packed.id,
          returnOrderId: r.id,
          direction: 'RETURN',
          bookingRef: 'orca-r-' + r.id,
          bookingState: 'CONFIRMED',
          active: true,
          trackingNumber: 'QA-RET-' + randomUUID(),
          chargeableWeightG: 10,
          shippingFee: 0,
          status: 'LABEL_CREATED',
          codAmountVnd: '0',
          ratingSnapshot: { synthetic: true },
          dispatchSnapshot: { synthetic: true },
        },
      });
      const lines = await owner.returnLine.findMany({
        where: { returnOrderId: r.id },
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        fulfillmentItemLotId: returnedSource.id,
        requestedQty: 1,
      });
      return { ...f, secondItem, returnedSource, returnId: r.id, reverse };
    }
    async function qaRealClaimPhoto(
      f: Awaited<ReturnType<typeof fixture>>,
      c: Result,
    ) {
      const photos = new ClaimsService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      const id = randomUUID();
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
        'base64',
      );
      const signed = await photos.presign(
        c.id,
        {
          expectedVersion: c.version,
          evidenceId: id,
          contentType: 'image/png',
          fileSizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
        f.sellerContext('claim_evidence.create') as Parameters<
          ClaimsService['presign']
        >[2],
      );
      expect(
        (
          await fetch(signed.uploadUrl, {
            method: signed.method,
            headers: signed.headers,
            body: new Uint8Array(bytes),
          })
        ).ok,
      ).toBe(true);
      await photos.confirm(
        c.id,
        id,
        { expectedVersion: c.version },
        f.sellerContext('claim_evidence.update') as Parameters<
          ClaimsService['confirm']
        >[3],
      );
      return { ...c, version: c.version + 1 };
    }
    it.each([
      ['positive returned A quantity 1', 'returned', 1],
      ['wrong item B absent from return', 'other', 1],
      ['A quantity 2 exceeds one returned unit', 'returned', 2],
    ] as const)(
      'enforces the partial return source: %s',
      async (_scenario, selected, qty) => {
        const f = await qaPartialReturnFixture();
        const id = randomUUID();
        const opened = command(
          app,
          f.sellerContext('claim.create'),
          'OPEN',
          id,
          id,
          {
            fulfillmentItemId:
              selected === 'other' ? f.secondItem.id : f.fulfillmentItem.id,
            returnOrderId: f.returnId,
            affectedQty: qty,
            incidentType: 'DAMAGED',
            note: 'Synthetic damage explicitly attributed to this reverse transport',
          },
        );
        if (selected === 'other' || qty > 1) {
          await expect(opened).rejects.toThrow('CLAIM.QUANTITY_EXCEEDED');
          expect(await owner.claim.count({ where: { id } })).toBe(0);
          expect(
            await owner.claimCreditIntent.count({ where: { claimId: id } }),
          ).toBe(0);
          expect(
            await owner.sellerLedgerEntry.count({
              where: { sourceType: 'APPROVED_CLAIM', sourceId: id },
            }),
          ).toBe(0);
          return;
        }
        const c = await qaRealClaimPhoto(f, await opened);
        const investigated = await command(
          app,
          f.platformContext(ops, 'claim_investigation.update'),
          'INVESTIGATE',
          id,
          randomUUID(),
          {
            expectedVersion: c.version,
            responsibility: 'CARRIER',
            complete: true,
            note: 'Synthetic review of explicitly return-bound carrier damage',
          },
        );
        const approved = await approve(f, investigated);
        await new LedgerFacade(worker, new BillingClock()).credit({
          tenantId: f.seller.tenantId,
          sourceType: 'APPROVED_CLAIM',
          sourceId: id,
        });
        const recorded = await owner.claim.findUniqueOrThrow({ where: { id } });
        const ledger = await owner.sellerLedgerEntry.findMany({
          where: {
            tenantId: f.seller.tenantId,
            sourceType: 'APPROVED_CLAIM',
            sourceId: id,
          },
        });
        expect(recorded.returnOrderId).toBe(f.returnId);
        expect(recorded.status).toBe('CREDITED');
        expect(recorded.carrierDisputeId).not.toBeNull();
        expect(ledger).toHaveLength(1);
        expect(ledger[0]?.signedAmountVnd.toString()).toBe(
          String(150000 * qty),
        );
        expect(approved.approvedAmountVnd).toBe('150000');
      },
    );
    it.each(['before investigation', 'before approval'] as const)(
      'credits a valid carrier claim when the return is delivered %s',
      async (stage) => {
        const f = await qaPartialReturnFixture();
        const id = randomUUID();
        const c = await qaRealClaimPhoto(
          f,
          await command(app, f.sellerContext('claim.create'), 'OPEN', id, id, {
            fulfillmentItemId: f.fulfillmentItem.id,
            returnOrderId: f.returnId,
            affectedQty: 1,
            incidentType: 'DAMAGED',
            note: 'Synthetic damage to the one unit actually returned',
          }),
        );
        const investigate = () =>
          command(
            app,
            f.platformContext(ops, 'claim_investigation.update'),
            'INVESTIGATE',
            id,
            randomUUID(),
            {
              expectedVersion: c.version,
              responsibility: 'CARRIER',
              complete: true,
              note: 'Synthetic return-carrier damage with verified evidence',
            },
          );
        const reviewed =
          stage === 'before approval' ? await investigate() : null;
        // Use the real restricted worker gateway, not an owner-authored status edit.
        // This is exactly the mutation called by TrackingService.pollReturns.
        const observationTime = new Date();
        const [observation] = await worker.withOrcaContext(
          {
            actorScope: 'SYSTEM',
            systemJob: 'dispatch_booking',
            action: 'shipment.update',
            tenantId: f.seller.tenantId,
            jobId: f.returnId,
          },
          (tx) => tx.$queryRaw<{ applied: boolean }[]>`
          SELECT public.orca_reverse_tracking_apply(
            ${f.reverse.id}::uuid,${'DELIVERED'},${observationTime}::timestamptz,
            ${'QA-DELIVERED-' + randomUUID()}) AS applied`,
        );
        expect(observation?.applied).toBe(true);
        const terminal = await owner.shipment.findUniqueOrThrow({
          where: { id: f.reverse.id },
        });
        expect(terminal).toMatchObject({
          active: false,
          status: 'DELIVERED',
          bookingState: 'CONFIRMED',
        });
        expect(terminal.deliveredAt).not.toBeNull();
        const approved = await approve(f, reviewed ?? (await investigate()));
        expect(approved.approvedAmountVnd).toBe('150000');
        const ledger = new LedgerFacade(worker, new BillingClock());
        const credit = {
          tenantId: f.seller.tenantId,
          sourceType: 'APPROVED_CLAIM' as const,
          sourceId: id,
        };
        await ledger.credit(credit);
        await ledger.credit(credit);
        expect(
          (await owner.claim.findUniqueOrThrow({ where: { id } })).status,
        ).toBe('CREDITED');
        expect(
          await owner.sellerLedgerEntry.count({
            where: { sourceType: 'APPROVED_CLAIM', sourceId: id },
          }),
        ).toBe(1);
      },
    );
    it('serializes return-specific units and releases them after rejection', async () => {
      const f = await qaPartialReturnFixture();
      const create = async (id: string) =>
        command(app, f.sellerContext('claim.create'), 'OPEN', id, id, {
          fulfillmentItemId: f.fulfillmentItem.id,
          returnOrderId: f.returnId,
          affectedQty: 1,
          incidentType: 'DAMAGED',
          note: 'Synthetic one-unit partial return damage',
        });
      const attempts = await Promise.allSettled([
        create(randomUUID()),
        create(randomUUID()),
      ]);
      expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(attempts.filter((r) => r.status === 'rejected')).toHaveLength(1);
      const accepted = attempts.find((r) => r.status === 'fulfilled');
      if (!accepted || accepted.status !== 'fulfilled')
        throw new Error('One valid return claim required');
      const photographed = await qaRealClaimPhoto(f, accepted.value);
      const reviewed = await command(
        app,
        f.platformContext(ops, 'claim_investigation.update'),
        'INVESTIGATE',
        photographed.id,
        randomUUID(),
        {
          expectedVersion: photographed.version,
          responsibility: 'SELLER',
          complete: true,
          note: 'Synthetic evidence proves seller responsibility',
        },
      );
      await command(
        app,
        f.platformContext(accountant, 'claim_decision.update'),
        'REJECT',
        reviewed.id,
        randomUUID(),
        {
          expectedVersion: reviewed.version,
          note: 'Synthetic reviewed seller responsibility',
        },
      );
      await expect(create(randomUUID())).resolves.toMatchObject({
        status: 'OPEN',
      });
      expect(
        await owner.claimCreditIntent.count({
          where: { tenantId: f.seller.tenantId },
        }),
      ).toBe(0);
    });
    it('blocks approval of a historical claim bound to an item absent from its return', async () => {
      const f = await qaPartialReturnFixture();
      const validId = randomUUID();
      const openedValid = await command(
        app,
        f.sellerContext('claim.create'),
        'OPEN',
        validId,
        validId,
        {
          fulfillmentItemId: f.fulfillmentItem.id,
          returnOrderId: f.returnId,
          affectedQty: 1,
          incidentType: 'DAMAGED',
          note: 'Synthetic valid source for legacy fixture',
        },
      );
      const valid = await owner.claim.findUniqueOrThrow({
        where: { id: validId },
      });
      const id = randomUUID();
      // Owner fixtures model an invalid OPEN row created before the correction;
      // no immutable evidence is rewritten and no trigger is disabled.
      await owner.claim.create({
        data: {
          ...valid,
          id,
          fulfillmentItemId: f.secondItem.id,
          evidenceKey: `claim:${id}`,
        },
      });
      const c = await qaRealClaimPhoto(f, { ...openedValid, id });
      const reviewed = await command(
        app,
        f.platformContext(ops, 'claim_investigation.update'),
        'INVESTIGATE',
        id,
        randomUUID(),
        {
          expectedVersion: c.version,
          responsibility: 'CARRIER',
          complete: true,
          note: 'Synthetic pre-correction attribution now requires source validation',
        },
      );
      await expect(approve(f, reviewed)).rejects.toThrow(
        'CLAIM.QUANTITY_EXCEEDED',
      );
      expect(
        await owner.claimCreditIntent.count({ where: { claimId: id } }),
      ).toBe(0);
      await command(
        app,
        f.platformContext(accountant, 'claim_decision.update'),
        'REJECT',
        id,
        randomUUID(),
        {
          expectedVersion: reviewed.version,
          note: 'Reject invalid historical return source',
        },
      );
    });
    it('keeps a cancelled reverse booking ineligible at compensation approval', async () => {
      const f = await qaPartialReturnFixture();
      const id = randomUUID();
      const c = await qaRealClaimPhoto(
        f,
        await command(app, f.sellerContext('claim.create'), 'OPEN', id, id, {
          fulfillmentItemId: f.fulfillmentItem.id,
          returnOrderId: f.returnId,
          affectedQty: 1,
          incidentType: 'DAMAGED',
          note: 'Synthetic valid reverse source before cancellation',
        }),
      );
      const reviewed = await command(
        app,
        f.platformContext(ops, 'claim_investigation.update'),
        'INVESTIGATE',
        id,
        randomUUID(),
        {
          expectedVersion: c.version,
          responsibility: 'CARRIER',
          complete: true,
          note: 'Synthetic evidence reviewed before cancellation',
        },
      );
      await worker.withOrcaContext(
        {
          actorScope: 'SYSTEM',
          systemJob: 'dispatch_booking',
          action: 'shipment.update',
          tenantId: f.seller.tenantId,
          jobId: f.returnId,
        },
        (tx) =>
          tx.$queryRaw`SELECT public.orca_reverse_tracking_apply(${f.reverse.id}::uuid,${'CANCELLED'},${new Date()}::timestamptz,${'QA-CANCELLED-' + randomUUID()})`,
      );
      await expect(approve(f, reviewed)).rejects.toThrow(
        'CLAIM.CARRIER_REQUIRED',
      );
      expect(
        await owner.claimCreditIntent.count({ where: { claimId: id } }),
      ).toBe(0);
    });
    it('accepts tracked completed outbound evidence without binding it to the return leg', async () => {
      const f = await qaPartialReturnFixture();
      const id = randomUUID();
      const c = await qaRealClaimPhoto(
        f,
        await command(app, f.sellerContext('claim.create'), 'OPEN', id, id, {
          fulfillmentItemId: f.fulfillmentItem.id,
          affectedQty: 1,
          incidentType: 'DAMAGED',
          note: 'Synthetic outbound transport damage discovered after delivery',
        }),
      );
      const reviewed = await command(
        app,
        f.platformContext(ops, 'claim_investigation.update'),
        'INVESTIGATE',
        id,
        randomUUID(),
        {
          expectedVersion: c.version,
          responsibility: 'CARRIER',
          complete: true,
          note: 'Synthetic completed outbound carrier evidence',
        },
      );
      const approved = await approve(f, reviewed);
      expect(approved.approvedAmountVnd).toBe('150000');
      await new LedgerFacade(worker, new BillingClock()).credit({
        tenantId: f.seller.tenantId,
        sourceType: 'APPROVED_CLAIM',
        sourceId: id,
      });
      expect(
        (await owner.claim.findUniqueOrThrow({ where: { id } })).status,
      ).toBe('CREDITED');
    });
    it('does not reuse parcel units with an unbound non-rejected historical claim', async () => {
      const f = await fixture();
      await owner.claim.create({
        data: {
          tenantId: f.seller.tenantId,
          fulfillmentOrderId: f.parcel.id,
          responsibility: 'ORCA_WAREHOUSE',
          status: 'OPEN',
          affectedQty: 2,
          declaredCostSnapshotVnd: '150000',
          contractCapSnapshotVnd: '200000',
          evidenceKey: 'synthetic-legacy-claim',
        },
      });
      await expect(open(f)).rejects.toThrow('CLAIM.LEGACY_REVIEW_REQUIRED');
      expect(
        await owner.claim.count({ where: { fulfillmentOrderId: f.parcel.id } }),
      ).toBe(1);
    });
    it('loads the private queue and searches source SKU even without a historical label snapshot', async () => {
      const f = await fixture();
      const product = await owner.product.findUniqueOrThrow({
        where: { id: f.item.productId },
      });
      const options = await app.withOrcaContext(
        f.sellerContext('claim_options.read'),
        (tx) =>
          tx.$queryRaw<
            {
              value: Array<{
                fulfillmentItemId: string;
                remainingQty: number;
                sku: string;
              }>;
            }[]
          >`SELECT public.orca_claim_options(${product.sku},NULL::uuid) AS value`,
      );
      expect(options[0]?.value).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fulfillmentItemId: f.fulfillmentItem.id,
            remainingQty: 4,
            sku: product.sku,
          }),
        ]),
      );
      const c = await open(f);
      const queue = await app.withOrcaContext(
        f.sellerContext('claim.read'),
        (tx) =>
          tx.$queryRaw<
            { value: Array<{ id: string; tenantId: string }> }[]
          >`SELECT public.orca_claim_list(NULL::uuid,NULL::text) AS value`,
      );
      expect(queue[0]?.value).toHaveLength(1);
      expect(queue[0]?.value[0]).toMatchObject({
        id: c.id,
        tenantId: f.seller.tenantId,
      });
    });
    it.each(['app_user', 'orca_app'])(
      'caps and posts exactly once using actual LedgerFacade with %s',
      async (principal) => {
        const db = principal === 'app_user' ? app : alternate,
          f = await fixture(),
          c = await investigated(f, 'ORCA_WAREHOUSE', db);
        const operation = randomUUID();
        const approved = await approve(f, c, operation, db);
        expect(approved).toMatchObject({
          status: 'APPROVED',
          approvedAmountVnd: '200000',
        });
        expect(await approve(f, c, operation, db)).toEqual(approved);
        const ledger = new LedgerFacade(worker, new BillingClock());
        const source = {
          tenantId: f.seller.tenantId,
          sourceType: 'APPROVED_CLAIM' as const,
          sourceId: c.id,
        };
        await ledger.credit(source);
        await ledger.credit(source);
        const entries = await owner.sellerLedgerEntry.findMany({
          where: {
            tenantId: f.seller.tenantId,
            sourceType: 'APPROVED_CLAIM',
            sourceId: c.id,
          },
        });
        expect(entries).toHaveLength(1);
        expect(entries[0]?.signedAmountVnd.toString()).toBe('200000');
        expect(entries[0]?.entryType).toBe('CLAIM_CREDIT');
        expect(
          (await owner.claim.findUniqueOrThrow({ where: { id: c.id } })).status,
        ).toBe('CREDITED');
      },
    );
    it('keeps a claim pending until verified evidence exists', async () => {
      const f = await fixture(),
        c = await open(f);
      await expect(
        command(
          app,
          f.platformContext(ops, 'claim_investigation.update'),
          'INVESTIGATE',
          c.id,
          randomUUID(),
          {
            expectedVersion: c.version,
            responsibility: 'ORCA_WAREHOUSE',
            complete: true,
            note: 'Missing photographs must stay pending',
          },
        ),
      ).rejects.toThrow('CLAIM.EVIDENCE_REQUIRED');
      await expect(approve(f, c)).rejects.toThrow(
        'CLAIM.INVESTIGATION_REQUIRED',
      );
      await expect(
        command(
          app,
          f.platformContext(accountant, 'claim_decision.update', false),
          'REJECT',
          c.id,
          randomUUID(),
          {
            expectedVersion: c.version,
            note: 'Reject also requires completed investigation',
          },
        ),
      ).rejects.toThrow('CLAIM.INVESTIGATION_REQUIRED');
      expect(
        await owner.claimCreditIntent.count({ where: { claimId: c.id } }),
      ).toBe(0);
    });
    it('never compensates seller liability', async () => {
      const f = await fixture(),
        c = await investigated(f, 'SELLER');
      await expect(approve(f, c)).rejects.toThrow(
        'CLAIM.SELLER_NOT_COMPENSABLE',
      );
      expect(
        await owner.claimCreditIntent.count({ where: { claimId: c.id } }),
      ).toBe(0);
    });
    it('rejects without a financial effect and frees reserved claim quantity', async () => {
      const f = await fixture(2),
        c = await investigated(f, 'SELLER');
      await expect(open(f)).rejects.toThrow('CLAIM.QUANTITY_EXCEEDED');
      await command(
        app,
        f.platformContext(accountant, 'claim_decision.update', false),
        'REJECT',
        c.id,
        randomUUID(),
        {
          expectedVersion: c.version,
          note: 'Insufficient evidence after review',
        },
      );
      expect((await open(f)).status).toBe('OPEN');
      expect(
        await owner.claimCreditIntent.count({ where: { claimId: c.id } }),
      ).toBe(0);
    });
    it('serializes competing claims for the same parcel units', async () => {
      const f = await fixture(2);
      const attempts = await Promise.allSettled([open(f), open(f, alternate)]);
      expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await owner.claim.count({
          where: { fulfillmentItemId: f.fulfillmentItem.id },
        }),
      ).toBe(1);
    });
    it('denies Ops without a selected warehouse, with a wrong selection, and after revocation', async () => {
      const f = await fixture(),
        other = await fixture(),
        c = await photo(f, await open(f));
      const payload = {
        expectedVersion: c.version,
        responsibility: 'ORCA_WAREHOUSE',
        complete: true,
        note: 'Scope must be live for every investigation',
      };
      const wrongWarehouseRead = await app.withOrcaContext(
        {
          ...f.platformContext(ops, 'claim.read'),
          warehouseId: other.warehouse.id,
        },
        (tx) =>
          tx.$queryRaw<
            { value: unknown }[]
          >`SELECT public.orca_claim_json(${c.id}::uuid) AS value`,
      );
      expect(wrongWarehouseRead[0]?.value).toBeNull();
      await expect(
        command(
          app,
          f.platformContext(ops, 'claim_investigation.update', false),
          'INVESTIGATE',
          c.id,
          randomUUID(),
          payload,
        ),
      ).rejects.toThrow('CLAIM.NOT_FOUND');
      await expect(
        command(
          app,
          {
            ...f.platformContext(ops, 'claim_investigation.update'),
            warehouseId: other.warehouse.id,
          },
          'INVESTIGATE',
          c.id,
          randomUUID(),
          payload,
        ),
      ).rejects.toThrow('CLAIM.NOT_FOUND');
      await owner.platformUserWarehouse.update({
        where: { id: f.assignment.id },
        data: { revokedAt: new Date() },
      });
      await expect(
        command(
          app,
          f.platformContext(ops, 'claim_investigation.update'),
          'INVESTIGATE',
          c.id,
          randomUUID(),
          payload,
        ),
      ).rejects.toThrow('CLAIM.NOT_FOUND');
    });
    it('does not let another seller read, attach evidence or claim the source item', async () => {
      const f = await fixture(),
        other = await fixture(),
        c = await open(f);
      const rows = await app.withOrcaContext(
        other.sellerContext('claim.read'),
        (tx) =>
          tx.$queryRaw<
            { value: unknown }[]
          >`SELECT public.orca_claim_json(${c.id}::uuid) AS value`,
      );
      expect(rows[0]?.value).toBeNull();
      const id = randomUUID();
      await expect(
        command(app, other.sellerContext('claim.create'), 'OPEN', id, id, {
          fulfillmentItemId: f.fulfillmentItem.id,
          affectedQty: 1,
          incidentType: 'LOST',
          note: 'Cross seller must be denied',
        }),
      ).rejects.toThrow('CLAIM.NOT_FOUND');
    });
    it('rejects changed payload reusing an operation ID and stale decisions', async () => {
      const f = await fixture(),
        c = await investigated(f);
      const id = randomUUID();
      await approve(f, c, id);
      await expect(
        command(
          app,
          f.platformContext(accountant, 'claim_decision.update', false),
          'APPROVE',
          c.id,
          id,
          {
            expectedVersion: c.version,
            note: 'Different request under the same operation',
          },
        ),
      ).rejects.toMatchObject({ meta: { code: '23505' } });
      await expect(approve(f, c)).rejects.toThrow('CLAIM.CLOSED');
    });
    it('prevents raw API SQL from changing a reviewed amount', async () => {
      const f = await fixture(),
        c = await investigated(f);
      await approve(f, c);
      const count = await app.withOrcaContext(
        f.platformContext(accountant, 'claim_decision.update', false),
        (tx) =>
          tx.claim.updateMany({
            where: { id: c.id },
            data: { approvedAmountVnd: '999999999' },
          }),
      );
      expect(count.count).toBe(0);
      expect(
        (
          await owner.claim.findUniqueOrThrow({ where: { id: c.id } })
        ).approvedAmountVnd?.toString(),
      ).toBe('200000');
    });
    it('records zero-cap approval without inventing a positive ledger credit or pending intent', async () => {
      const f = await fixture(4, '150000', '0'),
        c = await investigated(f);
      const result = await approve(f, c);
      expect(result).toMatchObject({
        status: 'APPROVED',
        approvedAmountVnd: '0',
        creditState: 'NOT_DUE',
      });
      expect(
        await owner.claimCreditIntent.count({ where: { claimId: c.id } }),
      ).toBe(0);
    });
    it('recovers a durable credit after dependency failure without repeating money', async () => {
      const f = await fixture(),
        c = await investigated(f);
      await approve(f, c);
      const unavailable = new ClaimCreditService(worker, {
        credit: async () => {
          throw new Error('Synthetic ledger outage');
        },
      });
      await unavailable.sweep();
      const pending = await owner.claimCreditIntent.findUniqueOrThrow({
        where: { claimId: c.id },
      });
      expect(pending.completedAt).toBeNull();
      expect(pending.lastError).toBe('CLAIM.CREDIT_RETRY_PENDING');
      expect(
        (await owner.claim.findUniqueOrThrow({ where: { id: c.id } })).status,
      ).toBe('APPROVED');
      await owner.claimCreditIntent.update({
        where: { claimId: c.id },
        data: { availableAt: new Date(Date.now() - 1000) },
      });
      const recovery = new ClaimCreditService(
        worker,
        new LedgerFacade(worker, new BillingClock()),
      );
      await recovery.sweep();
      await recovery.sweep();
      expect(
        (
          await owner.claimCreditIntent.findUniqueOrThrow({
            where: { claimId: c.id },
          })
        ).completedAt,
      ).not.toBeNull();
      expect(
        await owner.sellerLedgerEntry.count({
          where: {
            tenantId: f.seller.tenantId,
            sourceType: 'APPROVED_CLAIM',
            sourceId: c.id,
          },
        }),
      ).toBe(1);
    });
    it('credits a carrier case while its linked recovery dispute is still open', async () => {
      const f = await fixture();
      const carrier = await owner.carrier.create({
        data: {
          code: 'CLAIM-' + randomUUID(),
          name: 'Synthetic claim carrier',
        },
      });
      const service = await owner.carrierService.create({
        data: {
          carrierId: carrier.id,
          code: 'SYNTHETIC',
          name: 'Synthetic service',
          transportMode: 'ROAD',
          volumetricDivisor: 6000,
        },
      });
      const account = await owner.carrierAccount.create({
        data: {
          warehouseId: f.warehouse.id,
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
      const packed = await owner.packingRecord.create({
        data: {
          tenantId: f.seller.tenantId,
          fulfillmentOrderId: f.parcel.id,
          warehouseId: f.warehouse.id,
          actualWeightG: 10,
          actualLengthCm: '1',
          actualWidthCm: '1',
          actualHeightCm: '1',
          packedByPlatformUserId: '00000300-0000-0000-0000-000000000004',
          packedAt: new Date(),
          contentVerifiedAt: new Date(),
        },
      });
      await owner.shipment.create({
        data: {
          tenantId: f.seller.tenantId,
          fulfillmentOrderId: f.parcel.id,
          warehouseId: f.warehouse.id,
          carrierId: carrier.id,
          carrierAccountId: account.id,
          packingRecordId: packed.id,
          codAmountVnd: '200000',
          ratingSnapshot: { synthetic: true },
          dispatchSnapshot: { synthetic: true },
          serviceId: service.id,
          chargeableWeightG: 10,
          shippingFee: '0',
          status: 'LABEL_CREATED',
          bookingState: 'CONFIRMED',
          bookingRef: randomUUID(),
          trackingNumber: 'SYNTHETIC-' + randomUUID(),
        },
      });
      const c = await investigated(f, 'CARRIER');
      await approve(f, c);
      const claim = await owner.claim.findUniqueOrThrow({
        where: { id: c.id },
      });
      expect(claim.carrierDisputeId).not.toBeNull();
      await new LedgerFacade(worker, new BillingClock()).credit({
        tenantId: f.seller.tenantId,
        sourceType: 'APPROVED_CLAIM',
        sourceId: c.id,
      });
      expect(
        (await owner.claim.findUniqueOrThrow({ where: { id: c.id } })).status,
      ).toBe('CREDITED');
      expect(
        (
          await owner.disputeTicket.findUniqueOrThrow({
            where: { id: claim.carrierDisputeId ?? '' },
          })
        ).status,
      ).toBe('OPEN');
    });
    it('includes a claim credit exactly once on the next statement and waits for its ledger posting', async () => {
      const f = await fixture(),
        c = await investigated(f);
      await approve(f, c);
      const today = new Date(Date.now() + 7 * 3600000),
        period = today.toISOString().slice(0, 7);
      const closeAt = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 3),
      );
      const invoice = new MonthlyInvoiceService(app, { now: () => closeAt });
      await expect(
        invoice.close(f.seller.tenantId, period, REHEARSAL_ACCOUNTANT),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_SOURCES_PENDING' });
      await new LedgerFacade(worker, new BillingClock()).credit({
        tenantId: f.seller.tenantId,
        sourceType: 'APPROVED_CLAIM',
        sourceId: c.id,
      });
      const result = await invoice.close(
        f.seller.tenantId,
        period,
        REHEARSAL_ACCOUNTANT,
      );
      expect(
        await invoice.close(f.seller.tenantId, period, REHEARSAL_ACCOUNTANT),
      ).toEqual(result);
      const ledger = await owner.sellerLedgerEntry.findFirstOrThrow({
        where: {
          sourceType: 'APPROVED_CLAIM',
          sourceId: c.id,
          tenantId: f.seller.tenantId,
        },
      });
      const lines = await owner.invoiceLine.findMany({
        where: { tenantId: f.seller.tenantId, ledgerEntryId: ledger.id },
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]?.amountVnd.toString()).toBe('-200000');
      expect(lines[0]?.descriptionSnapshot).toBe('CLAIM_CREDIT');
    });
    it('stores real private claim images, verifies bytes and reauthorizes downloads', async () => {
      const f = await fixture(),
        c = await open(f),
        evidenceId = randomUUID();
      const photos = new ClaimsService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
        'base64',
      );
      const upload = await photos.presign(
        c.id,
        {
          expectedVersion: c.version,
          evidenceId,
          contentType: 'image/png',
          fileSizeBytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
        f.sellerContext('claim_evidence.create') as Parameters<
          ClaimsService['presign']
        >[2],
      );
      expect(
        (
          await fetch(upload.uploadUrl, {
            method: upload.method,
            headers: upload.headers,
            body: new Uint8Array(bytes),
          })
        ).ok,
      ).toBe(true);
      await photos.confirm(
        c.id,
        evidenceId,
        { expectedVersion: c.version },
        f.sellerContext('claim_evidence.update') as Parameters<
          ClaimsService['confirm']
        >[3],
      );
      const intent = await owner.claimEvidence.findUniqueOrThrow({
        where: { id: evidenceId },
      });
      expect(intent.verifiedAt).not.toBeNull();
      const anonymous = await fetch(
        `${process.env['CLAIMS_TEST_STORAGE_ENDPOINT']}/orca-claims-test/${intent.objectKey}`,
      );
      expect(anonymous.status).toBe(403);
      const signed = await photos.download(
        c.id,
        evidenceId,
        f.platformContext(ops, 'claim_evidence.read') as Parameters<
          ClaimsService['download']
        >[2],
      );
      expect(
        Buffer.from(await (await fetch(signed.downloadUrl)).arrayBuffer()),
      ).toEqual(bytes);
      await owner.platformUserWarehouse.update({
        where: { id: f.assignment.id },
        data: { revokedAt: new Date() },
      });
      await expect(
        photos.download(
          c.id,
          evidenceId,
          f.platformContext(ops, 'claim_evidence.read') as Parameters<
            ClaimsService['download']
          >[2],
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.NOT_FOUND' });
    });
    it('permits the SRS role union of Ops and Accountant after completed investigation', async () => {
      const f = await fixture();
      const role = await owner.role.findFirstOrThrow({
        where: { code: 'ORCA_ACCOUNTANT', deletedAt: null },
      });
      const grant = await owner.platformUserRole.create({
        data: {
          platformUserId: ops,
          roleId: role.id,
          assignedBy: '00000300-0000-0000-0000-000000000001',
        },
      });
      try {
        const c = await investigated(f);
        const decision = await command(
          app,
          f.platformContext(ops, 'claim_decision.update', false),
          'APPROVE',
          c.id,
          randomUUID(),
          {
            expectedVersion: c.version,
            note: 'Accountant role reviews after completed Ops investigation',
          },
        );
        expect(decision).toMatchObject({
          status: 'APPROVED',
          approvedAmountVnd: '200000',
        });
      } finally {
        await owner.platformUserRole.update({
          where: { id: grant.id },
          data: { revokedAt: new Date() },
        });
      }
    });
    it('does not use an Admin role to bypass an Ops warehouse assignment', async () => {
      const f = await fixture(),
        c = await open(f);
      const role = await owner.role.findFirstOrThrow({
        where: { code: 'ORCA_ADMIN', deletedAt: null },
      });
      const grant = await owner.platformUserRole.create({
        data: {
          platformUserId: ops,
          roleId: role.id,
          assignedBy: '00000300-0000-0000-0000-000000000001',
        },
      });
      try {
        await owner.platformUserWarehouse.update({
          where: { id: f.assignment.id },
          data: { revokedAt: new Date() },
        });
        await expect(
          command(
            app,
            f.platformContext(ops, 'claim_investigation.update'),
            'INVESTIGATE',
            c.id,
            randomUUID(),
            {
              expectedVersion: c.version,
              responsibility: 'SELLER',
              complete: false,
              note: 'An administrative read grant must not authorize warehouse investigation',
            },
          ),
        ).rejects.toThrow('CLAIM.NOT_FOUND');
      } finally {
        await owner.platformUserRole.update({
          where: { id: grant.id },
          data: { revokedAt: new Date() },
        });
      }
    });

    it('QA live Ops can recover upload capacity after an unavailable uploader abandoned ten pending images', async () => {
      const f = await fixture(),
        c = await open(f);
      const pending = [];
      for (let i = 0; i < 10; i++) {
        const id = randomUUID();
        pending.push(id);
        await app.withOrcaContext(
          f.sellerContext('claim_evidence.create'),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${id}::uuid,${JSON.stringify({ expectedVersion: c.version, contentType: 'image/png', fileSizeBytes: 64, sha256: 'a'.repeat(64) })}::jsonb)`,
        );
      }
      await expect(
        app.withOrcaContext(
          f.platformContext(ops, 'claim_evidence.create'),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${randomUUID()}::uuid,${JSON.stringify({ expectedVersion: c.version, contentType: 'image/png', fileSizeBytes: 64, sha256: 'b'.repeat(64) })}::jsonb)`,
        ),
      ).rejects.toThrow('CLAIM.EVIDENCE_LIMIT');
      await owner.claimEvidence.updateMany({
        where: { claimId: c.id },
        data: { createdAt: new Date(Date.now() - 31 * 60 * 1000) },
      });
      await owner.user.update({
        where: { id: f.seller.seller.userId },
        data: { status: 'LOCKED' },
      });
      const visible = await app.withOrcaContext(
        f.platformContext(ops, 'claim.read'),
        (tx) =>
          tx.$queryRaw<
            { value: { evidence: unknown[] } }[]
          >`SELECT public.orca_claim_json(${c.id}::uuid) AS value`,
      );
      expect(visible[0]?.value.evidence).toHaveLength(0);
      const id = randomUUID();
      await expect(
        app.withOrcaContext(
          f.platformContext(ops, 'claim_evidence.create'),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${id}::uuid,${JSON.stringify({ expectedVersion: c.version, contentType: 'image/png', fileSizeBytes: 64, sha256: 'b'.repeat(64) })}::jsonb)`,
        ),
      ).resolves.toBeDefined();
      const expired = await owner.claimEvidence.findMany({
        where: { id: { in: pending } },
      });
      expect(expired).toHaveLength(10);
      for (const intent of expired)
        expect(intent).toMatchObject({
          verifiedAt: null,
          cancellationReason: 'UPLOAD_INTENT_EXPIRED',
          cancelledByScope: 'PLATFORM',
          cancelledByActorId: ops,
          cancelledAt: expect.any(Date),
        });
    });

    it('QA standard Owner-accepted terms permit a claim without individual Admin confirmation', async () => {
      const f = await fixture(4, '150000', '200000', { standard: true });
      await expect(open(f)).resolves.toMatchObject({ status: 'OPEN' });
    });
    it('QA credit approved after source contract expiry appears in the next statement', async () => {
      const f = await fixture(4, '150000', '200000', {
        effectiveTo: new Date('2026-10-31'),
        createdAt: new Date('2026-10-20T00:00:00Z'),
      });
      const c = await investigated(f);
      await approve(f, c);
      await new LedgerFacade(worker, new BillingClock()).credit({
        tenantId: f.seller.tenantId,
        sourceType: 'APPROVED_CLAIM',
        sourceId: c.id,
      });
      const claim = await owner.claim.findUniqueOrThrow({
        where: { id: c.id },
      });
      const renewed = await owner.sellerContract.create({
        data: {
          tenantId: f.seller.tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'SYNTHETIC-RENEWAL',
          planVersionId: f.seller.contract.planVersionId,
          serviceTariffVersionId: f.seller.contract.serviceTariffVersionId,
          freightTariffVersionId: f.seller.contract.freightTariffVersionId,
          status: 'CONFIRMED',
          confirmedAt: new Date('2026-10-31'),
          confirmedByPlatformUserId: '00000300-0000-0000-0000-000000000001',
          signedEvidenceKey: 'synthetic-renewal',
          effectiveFrom: new Date('2026-11-01'),
          depositRequiredVnd: f.seller.contract.depositRequiredVnd,
          creditLimitVnd: f.seller.contract.creditLimitVnd,
          claimCapVnd: f.seller.contract.claimCapVnd,
        },
      });
      expect(claim.status).toBe('CREDITED');
      const invoice = new MonthlyInvoiceService(app, {
        now: () => new Date('2026-12-03T12:00:00Z'),
      });
      await expect(
        invoice.close(f.seller.tenantId, '2026-11', REHEARSAL_ACCOUNTANT),
      ).resolves.toMatchObject({ invoiceIds: expect.any(Array) });
      const credit = await owner.sellerLedgerEntry.findFirstOrThrow({
        where: {
          sourceType: 'APPROVED_CLAIM',
          sourceId: c.id,
          entryType: 'CLAIM_CREDIT',
        },
      });
      const lines = await owner.invoiceLine.findMany({
        where: { ledgerEntryId: credit.id },
        include: { orcaInvoice: true },
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]?.orcaInvoice.contractId).toBe(f.seller.contract.id);
      expect(lines[0]?.orcaInvoice.contractId).not.toBe(renewed.id);
      expect(lines[0]?.amountVnd.toString()).toBe('-200000');
      await invoice.close(f.seller.tenantId, '2026-11', REHEARSAL_ACCOUNTANT);
      expect(
        await owner.invoiceLine.count({ where: { ledgerEntryId: credit.id } }),
      ).toBe(1);
      const financeContext: OrcaRlsContext = {
        actorScope: 'PLATFORM',
        platformUserId: accountant,
        tenantId: f.seller.tenantId,
        action: 'finance.create',
      };
      for (const db of [app, alternate]) {
        const sources = await db.withOrcaContext(
          financeContext,
          (tx) =>
            tx.$queryRaw`SELECT * FROM public.orca_claim_statement_contracts(${f.seller.tenantId}::uuid,${[credit.id]}::uuid[])`,
        );
        expect(sources).toEqual([
          { ledger_id: credit.id, contract_id: f.seller.contract.id },
        ]);
      }
      await expect(
        app.withOrcaContext(
          { ...financeContext, platformUserId: ops },
          (tx) =>
            tx.$queryRaw`SELECT * FROM public.orca_claim_statement_contracts(${f.seller.tenantId}::uuid,${[credit.id]}::uuid[])`,
        ),
      ).rejects.toThrow('Invoice close authority required');
      await expect(
        app.withOrcaContext(
          financeContext,
          (tx) =>
            tx.$queryRaw`SELECT * FROM public.orca_claim_statement_contracts(${randomUUID()}::uuid,${[credit.id]}::uuid[])`,
        ),
      ).rejects.toThrow('Invoice close authority required');
    });
    it('rejects STANDARD acceptance later than the original order', async () => {
      const f = await fixture(4, '150000', '200000', {
        standard: true,
        acceptedAt: new Date('2026-10-21'),
        createdAt: new Date('2026-10-20'),
      });
      await expect(open(f)).rejects.toThrow('CLAIM.CONTRACT_SNAPSHOT_REQUIRED');
    });
    it('does not treat unconfirmed CUSTOM terms as accepted STANDARD terms', async () => {
      const f = await fixture(4, '150000', '200000', {
        unconfirmedCustom: true,
      });
      await expect(open(f)).rejects.toThrow('CLAIM.CONTRACT_SNAPSHOT_REQUIRED');
    });
    it('keeps the ten verified image limit even when those images are old', async () => {
      const f = await fixture();
      let c = await open(f);
      for (let i = 0; i < 10; i++) c = await photo(f, c);
      await owner.claimEvidence.updateMany({
        where: { claimId: c.id },
        data: { createdAt: new Date(Date.now() - 31 * 60 * 1000) },
      });
      await expect(
        app.withOrcaContext(
          f.sellerContext('claim_evidence.create'),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${randomUUID()}::uuid,${JSON.stringify({ expectedVersion: c.version, contentType: 'image/png', fileSizeBytes: 64, sha256: 'b'.repeat(64) })}::jsonb)`,
        ),
      ).rejects.toThrow('CLAIM.EVIDENCE_LIMIT');
      expect(
        await owner.claimEvidence.count({
          where: {
            claimId: c.id,
            verifiedAt: { not: null },
            cancelledAt: null,
          },
        }),
      ).toBe(10);
    });
    it('serializes expired confirmation against capacity reclamation without reviving the old intent', async () => {
      const f = await fixture(),
        c = await open(f),
        oldId = randomUUID();
      const request = {
        expectedVersion: c.version,
        contentType: 'image/png',
        fileSizeBytes: 64,
        sha256: 'a'.repeat(64),
      };
      await app.withOrcaContext(
        f.sellerContext('claim_evidence.create'),
        (tx) =>
          tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${oldId}::uuid,${JSON.stringify(request)}::jsonb)`,
      );
      await owner.claimEvidence.update({
        where: { id: oldId },
        data: { createdAt: new Date(Date.now() - 31 * 60 * 1000) },
      });
      const results = await Promise.allSettled([
        app.withOrcaContext(
          f.sellerContext('claim_evidence.update'),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation('CONFIRM',${c.id}::uuid,${oldId}::uuid,${JSON.stringify(request)}::jsonb)`,
        ),
        alternate.withOrcaContext(
          f.platformContext(ops, 'claim_evidence.create'),
          (tx) =>
            tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${randomUUID()}::uuid,${JSON.stringify(request)}::jsonb)`,
        ),
      ]);
      expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
      expect(
        await owner.claimEvidence.findUniqueOrThrow({ where: { id: oldId } }),
      ).toMatchObject({
        verifiedAt: null,
        cancellationReason: 'UPLOAD_INTENT_EXPIRED',
        cancelledAt: expect.any(Date),
      });
    });
    it('maps expired and remotely reclaimed uploads through the real service error boundary', async () => {
      const f = await fixture(),
        c = await open(f),
        evidenceId = randomUUID();
      const request = {
        expectedVersion: c.version,
        evidenceId,
        contentType: 'image/png' as const,
        fileSizeBytes: 64,
        sha256: 'a'.repeat(64),
      };
      await app.withOrcaContext(
        f.sellerContext('claim_evidence.create'),
        (tx) =>
          tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${evidenceId}::uuid,${JSON.stringify(request)}::jsonb)`,
      );
      await owner.claimEvidence.update({
        where: { id: evidenceId },
        data: { createdAt: new Date(Date.now() - 31 * 60 * 1000) },
      });
      const photos = new ClaimsService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      const actor = f.sellerContext('claim_evidence.update') as Parameters<
        ClaimsService['confirm']
      >[3];
      await expect(
        photos.confirm(c.id, evidenceId, { expectedVersion: c.version }, actor),
      ).rejects.toMatchObject({
        code: 'CLAIM.EVIDENCE_EXPIRED',
        category: 'BUSINESS_RULE',
        messageKey: 'claim.EVIDENCE_EXPIRED',
      });
      await alternate.withOrcaContext(
        f.platformContext(ops, 'claim_evidence.create'),
        (tx) =>
          tx.$queryRaw`SELECT public.orca_claim_evidence_operation('PRESIGN',${c.id}::uuid,${randomUUID()}::uuid,${JSON.stringify(request)}::jsonb)`,
      );
      await expect(
        photos.confirm(c.id, evidenceId, { expectedVersion: c.version }, actor),
      ).rejects.toMatchObject({ code: 'CLAIM.EVIDENCE_EXPIRED' });
      await expect(
        photos.presign(
          c.id,
          request,
          f.sellerContext('claim_evidence.create') as Parameters<
            ClaimsService['presign']
          >[2],
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.EVIDENCE_EXPIRED' });
    });

    it('restricts the allowlisted task projection to assigned Warehouse Managers across all seven roles', async () => {
      const f = await fixture(),
        c = await open(f);
      await owner.platformUserWarehouse.createMany({
        data: [admin, manager, warehouseStaff, accountant].map(
          (platformUserId) => ({ platformUserId, warehouseId: f.warehouse.id }),
        ),
      });
      const tasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      const page = await tasks.list(
        platformTaskContext(
          manager,
          'claim_evidence_task.read',
          f.warehouse.id,
        ),
        f.warehouse.id,
      );
      expect(page.items).toEqual([
        {
          claimId: c.id,
          fulfillmentOrderId: f.parcel.id,
          sequenceNo: 1,
          incidentType: 'DAMAGED',
          status: 'OPEN',
          version: c.version,
          canSubmitEvidence: true,
        },
      ]);
      expect(Object.keys(page.items[0] ?? {}).sort()).toEqual(
        [
          'canSubmitEvidence',
          'claimId',
          'fulfillmentOrderId',
          'incidentType',
          'sequenceNo',
          'status',
          'version',
        ].sort(),
      );
      const deniedActors: OrcaDatabaseContext[] = [
        platformTaskContext(admin, 'claim_evidence_task.read', f.warehouse.id),
        platformTaskContext(ops, 'claim_evidence_task.read', f.warehouse.id),
        platformTaskContext(
          warehouseStaff,
          'claim_evidence_task.read',
          f.warehouse.id,
        ),
        platformTaskContext(
          accountant,
          'claim_evidence_task.read',
          f.warehouse.id,
        ),
        sellerTaskContext(
          f.seller.tenantId,
          f.seller.seller.userId,
          'claim_evidence_task.read',
        ),
        sellerTaskContext(
          f.seller.tenantId,
          f.seller.staff.userId,
          'claim_evidence_task.read',
        ),
      ];
      for (const actor of deniedActors)
        await expect(tasks.list(actor, f.warehouse.id)).rejects.toMatchObject({
          code: 'CLAIM.FORBIDDEN',
        });
    });

    it('requires a selected matching warehouse and a live Manager assignment for task reads', async () => {
      const f = await fixture();
      const assignment = await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      const tasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      await expect(
        tasks.list(
          platformTaskContext(manager, 'claim_evidence_task.read'),
          f.warehouse.id,
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
      const foreignWarehouse = randomUUID();
      await expect(
        tasks.list(
          platformTaskContext(
            manager,
            'claim_evidence_task.read',
            f.warehouse.id,
          ),
          foreignWarehouse,
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
      await expect(
        tasks.list(
          platformTaskContext(
            manager,
            'claim_evidence_task.read',
            foreignWarehouse,
          ),
          foreignWarehouse,
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
      await owner.platformUserWarehouse.update({
        where: { id: assignment.id },
        data: { revokedAt: new Date() },
      });
      await expect(
        tasks.list(
          platformTaskContext(
            manager,
            'claim_evidence_task.read',
            f.warehouse.id,
          ),
          f.warehouse.id,
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
    });

    it('rejects a revoked Manager before waiting on the claim row lock', async () => {
      const f = await fixture(),
        c = await open(f);
      const assignment = await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      await owner.platformUserWarehouse.update({
        where: { id: assignment.id },
        data: { revokedAt: new Date() },
      });
      const consume = jest.fn(async () => ({
        isAllowed: true,
        retryAfterSeconds: 0,
      }));
      const tasks = new ClaimEvidenceTaskService(app, storage, { consume });
      let signalLocked: () => void = () => undefined;
      let releaseLock: () => void = () => undefined;
      const locked = new Promise<void>((resolve) => {
        signalLocked = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const lockTransaction = owner.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM public.claims WHERE id=${c.id}::uuid FOR UPDATE`;
        signalLocked();
        await hold;
      });
      await locked;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          tasks
            .presign(
              c.id,
              f.warehouse.id,
              {
                expectedVersion: c.version,
                evidenceId: randomUUID(),
                contentType: 'image/png',
                fileSizeBytes: 64,
                sha256: 'a'.repeat(64),
              },
              platformTaskContext(
                manager,
                'claim_evidence_task.create',
                f.warehouse.id,
              ),
            )
            .then(
              () => ({ kind: 'resolved' as const }),
              (error: unknown) => ({ kind: 'rejected' as const, error }),
            ),
          new Promise<{ kind: 'blocked' }>((resolve) => {
            timeout = setTimeout(() => resolve({ kind: 'blocked' }), 1000);
          }),
        ]);
        expect(outcome).toMatchObject({
          kind: 'rejected',
          error: { code: 'CLAIM.NOT_FOUND' },
        });
        expect(consume).not.toHaveBeenCalled();
      } finally {
        if (timeout) clearTimeout(timeout);
        releaseLock();
        await lockTransaction;
      }
    });

    it('rejects a Manager from another warehouse before waiting on the claim row lock', async () => {
      const assignedWarehouse = await fixture();
      const foreignWarehouse = await fixture();
      const c = await open(foreignWarehouse);
      await owner.platformUserWarehouse.create({
        data: {
          platformUserId: manager,
          warehouseId: assignedWarehouse.warehouse.id,
        },
      });
      const consume = jest.fn(async () => ({
        isAllowed: true,
        retryAfterSeconds: 0,
      }));
      const tasks = new ClaimEvidenceTaskService(app, storage, { consume });
      let signalLocked: () => void = () => undefined;
      let releaseLock: () => void = () => undefined;
      const locked = new Promise<void>((resolve) => {
        signalLocked = resolve;
      });
      const hold = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const lockTransaction = owner.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM public.claims WHERE id=${c.id}::uuid FOR UPDATE`;
        signalLocked();
        await hold;
      });
      await locked;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const outcome = await Promise.race([
          tasks
            .presign(
              c.id,
              assignedWarehouse.warehouse.id,
              {
                expectedVersion: c.version,
                evidenceId: randomUUID(),
                contentType: 'image/png',
                fileSizeBytes: 64,
                sha256: 'a'.repeat(64),
              },
              platformTaskContext(
                manager,
                'claim_evidence_task.create',
                assignedWarehouse.warehouse.id,
              ),
            )
            .then(
              () => ({ kind: 'resolved' as const }),
              (error: unknown) => ({ kind: 'rejected' as const, error }),
            ),
          new Promise<{ kind: 'blocked' }>((resolve) => {
            timeout = setTimeout(() => resolve({ kind: 'blocked' }), 1000);
          }),
        ]);
        expect(outcome).toMatchObject({
          kind: 'rejected',
          error: { code: 'CLAIM.NOT_FOUND' },
        });
        expect(consume).not.toHaveBeenCalled();
      } finally {
        if (timeout) clearTimeout(timeout);
        releaseLock();
        await lockTransaction;
      }
    });

    it('creates no evidence intent when the limiter denies or errors', async () => {
      const f = await fixture(),
        c = await open(f),
        evidenceId = randomUUID();
      await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      const input = {
        expectedVersion: c.version,
        evidenceId,
        contentType: 'image/png' as const,
        fileSizeBytes: 64,
        sha256: 'a'.repeat(64),
      };
      const actor = platformTaskContext(
        manager,
        'claim_evidence_task.create',
        f.warehouse.id,
      );
      const deniedTasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => ({ isAllowed: false, retryAfterSeconds: 29 }),
      });
      await expect(
        deniedTasks.presign(c.id, f.warehouse.id, input, actor),
      ).rejects.toMatchObject({
        code: 'CLAIM.EVIDENCE_RATE_LIMITED',
        category: 'RATE_LIMIT',
        details: { retryAfter: 29 },
      });
      expect(
        await owner.claimEvidence.count({ where: { id: evidenceId } }),
      ).toBe(0);

      const failedLimiterTasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => {
          throw new Error('Synthetic Redis failure');
        },
      });
      await expect(
        failedLimiterTasks.presign(c.id, f.warehouse.id, input, actor),
      ).rejects.toMatchObject({
        code: 'CLAIM.EVIDENCE_RATE_LIMITER_UNAVAILABLE',
        category: 'DEPENDENCY_UNAVAILABLE',
      });
      expect(
        await owner.claimEvidence.count({ where: { id: evidenceId } }),
      ).toBe(0);
    });

    it('marks signer failures and permits retry with the same evidenceId', async () => {
      const f = await fixture(),
        c = await open(f),
        evidenceId = randomUUID();
      await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      const input = {
        expectedVersion: c.version,
        evidenceId,
        contentType: 'image/png' as const,
        fileSizeBytes: 64,
        sha256: 'a'.repeat(64),
      };
      const actor = platformTaskContext(
        manager,
        'claim_evidence_task.create',
        f.warehouse.id,
      );
      const failingStorage = {
        signUpload: async () => {
          throw new Error('Synthetic signer failure');
        },
        verify: async () => undefined,
      } as unknown as EvidenceStorage;
      const failedSignerTasks = new ClaimEvidenceTaskService(
        app,
        failingStorage,
        { consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }) },
      );

      await expect(
        failedSignerTasks.presign(c.id, f.warehouse.id, input, actor),
      ).rejects.toThrow('Synthetic signer failure');
      expect(
        await owner.claimEvidence.findUniqueOrThrow({
          where: { id: evidenceId },
        }),
      ).toMatchObject({
        cancellationReason: 'PRESIGN_FAILED',
        cancelledAt: expect.any(Date),
        cancelledByActorId: manager,
      });

      const retryTasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      await expect(
        retryTasks.presign(c.id, f.warehouse.id, input, actor),
      ).resolves.toMatchObject({ id: evidenceId });
      expect(
        await owner.claimEvidence.findUniqueOrThrow({
          where: { id: evidenceId },
        }),
      ).toMatchObject({
        cancellationReason: null,
        cancelledAt: null,
        verifiedAt: null,
      });
      expect(
        await owner.claimEvidence.count({ where: { id: evidenceId } }),
      ).toBe(1);
    });

    it('keeps B upload confirmable when concurrent presign A fails after B receives its URL', async () => {
      const f = await fixture(),
        c = await open(f),
        evidenceId = randomUUID();
      await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
        'base64',
      );
      const input = {
        expectedVersion: c.version,
        evidenceId,
        contentType: 'image/png' as const,
        fileSizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const actor = platformTaskContext(
        manager,
        'claim_evidence_task.create',
        f.warehouse.id,
      );
      const limiter = {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      };
      let enteredSigner: () => void = () => undefined;
      const signerEntered = new Promise<void>((resolve) => {
        enteredSigner = resolve;
      });
      let failSigner: () => void = () => undefined;
      const pendingSignature = new Promise<never>((_, reject) => {
        failSigner = () => reject(new Error('Synthetic signer failure A'));
      });
      const tasksA = new ClaimEvidenceTaskService(
        app,
        {
          signUpload: async () => {
            enteredSigner();
            return pendingSignature;
          },
        } as unknown as EvidenceStorage,
        limiter,
      );
      const tasksB = new ClaimEvidenceTaskService(app, storage, limiter);
      const outcomeA = expect(
        tasksA.presign(c.id, f.warehouse.id, input, actor),
      ).rejects.toThrow('Synthetic signer failure A');
      try {
        // A has committed its new intent, but storage signing is still blocked.
        await signerEntered;
        const uploadB = await tasksB.presign(
          c.id,
          f.warehouse.id,
          input,
          actor,
        );
        expect(uploadB.id).toBe(evidenceId);
        failSigner();
        await outcomeA;
        expect(
          await owner.claimEvidence.findUniqueOrThrow({
            where: { id: evidenceId },
          }),
        ).toMatchObject({
          cancelledAt: null,
          cancellationReason: null,
          presignIssuedAt: expect.any(Date),
        });
        const put = await fetch(uploadB.uploadUrl, {
          method: uploadB.method,
          headers: uploadB.headers,
          body: new Uint8Array(bytes),
        });
        expect(put.ok).toBe(true);
        await expect(
          tasksB.confirm(
            c.id,
            f.warehouse.id,
            evidenceId,
            { expectedVersion: c.version },
            platformTaskContext(
              manager,
              'claim_evidence_task.update',
              f.warehouse.id,
            ),
          ),
        ).resolves.toMatchObject({ id: evidenceId, version: c.version + 1 });
        expect(
          await owner.claimEvidence.count({ where: { id: evidenceId } }),
        ).toBe(1);
      } finally {
        failSigner();
        await outcomeA;
      }
    });

    it('uploads and confirms a private image for an assigned Manager with only signed headers', async () => {
      const f = await fixture(),
        c = await open(f);
      await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      const tasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      const evidenceId = randomUUID();
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
        'base64',
      );
      const input = {
        expectedVersion: c.version,
        evidenceId,
        contentType: 'image/png' as const,
        fileSizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const upload = await tasks.presign(
        c.id,
        f.warehouse.id,
        input,
        platformTaskContext(
          manager,
          'claim_evidence_task.create',
          f.warehouse.id,
        ),
      );
      expect(Object.keys(upload.headers).sort()).toEqual(
        ['Content-Type', 'x-amz-checksum-sha256'].sort(),
      );
      const put = await fetch(upload.uploadUrl, {
        method: upload.method,
        headers: upload.headers,
        body: new Uint8Array(bytes),
      });
      expect(put.ok).toBe(true);
      const confirmed = await tasks.confirm(
        c.id,
        f.warehouse.id,
        evidenceId,
        { expectedVersion: c.version },
        platformTaskContext(
          manager,
          'claim_evidence_task.update',
          f.warehouse.id,
        ),
      );
      expect(confirmed).toMatchObject({
        id: evidenceId,
        version: c.version + 1,
      });
      expect(confirmed.verifiedAt).toBeTruthy();
      expect(
        await owner.claimEvidence.findUniqueOrThrow({
          where: { id: evidenceId },
        }),
      ).toMatchObject({ verifiedAt: expect.any(Date) });
      expect(
        await owner.claim.findUniqueOrThrow({ where: { id: c.id } }),
      ).toMatchObject({ version: c.version + 1, status: 'OPEN' });
    });

    it('does not confirm a Manager upload after the warehouse assignment is revoked between PUT and confirm', async () => {
      const f = await fixture(),
        c = await open(f);
      const assignment = await owner.platformUserWarehouse.create({
        data: { platformUserId: manager, warehouseId: f.warehouse.id },
      });
      const tasks = new ClaimEvidenceTaskService(app, storage, {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      });
      const evidenceId = randomUUID();
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
        'base64',
      );
      const input = {
        expectedVersion: c.version,
        evidenceId,
        contentType: 'image/png' as const,
        fileSizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      const upload = await tasks.presign(
        c.id,
        f.warehouse.id,
        input,
        platformTaskContext(
          manager,
          'claim_evidence_task.create',
          f.warehouse.id,
        ),
      );
      const put = await fetch(upload.uploadUrl, {
        method: upload.method,
        headers: upload.headers,
        body: new Uint8Array(bytes),
      });
      expect(put.ok).toBe(true);
      await owner.platformUserWarehouse.update({
        where: { id: assignment.id },
        data: { revokedAt: new Date() },
      });
      await expect(
        tasks.confirm(
          c.id,
          f.warehouse.id,
          evidenceId,
          { expectedVersion: c.version },
          platformTaskContext(
            manager,
            'claim_evidence_task.update',
            f.warehouse.id,
          ),
        ),
      ).rejects.toMatchObject({ code: 'CLAIM.NOT_FOUND' });
      expect(
        await owner.claimEvidence.findUniqueOrThrow({
          where: { id: evidenceId },
        }),
      ).toMatchObject({ verifiedAt: null });
      expect(
        await owner.claim.findUniqueOrThrow({ where: { id: c.id } }),
      ).toMatchObject({ version: c.version, status: 'OPEN' });
    });
  },
);
