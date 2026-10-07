import { randomUUID } from 'node:crypto';

import { PrismaService } from './prisma/prisma.service';
import type { OrcaDatabaseContext } from './prisma/orca-database-context';

const runPostgres = process.env['ORCA_DB_TEST_APP_URL']
  ? describe
  : describe.skip;
const tenantId = '00000100-0000-0000-0000-000000000001';
const warehouseId = '00000400-0000-0000-0000-000000000001';
const seller: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  sellerUserId: '00000200-0000-0000-0000-000000000001',
  tenantId,
  action: 'asn.create',
};
const staff: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000004',
  warehouseId,
  action: 'execution.create',
};
const manager: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-4000-8000-000000000099',
  warehouseId,
  action: 'execution.update',
};

runPostgres('Inbound receipt and discrepancy contracts with real RLS', () => {
  let db: PrismaService;
  let asnId: string;
  beforeAll(async () => {
    const url = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
    if (
      !url.pathname.endsWith('_test') ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    )
      throw new Error('Only loopback disposable *_test DB is allowed');
    db = new PrismaService({ datasources: { db: { url: url.toString() } } });
    const asn = await db.withOrcaActor(seller, (tx) =>
      tx.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `TEST-${randomUUID()}`,
          status: 'DRAFT',
          cartonLabelRefs: [],
          createdByUserId: seller.sellerUserId,
        },
      }),
    );
    asnId = asn.id;
  });
  afterAll(async () => {
    await db?.$disconnect();
  });
  const receiptData = () => ({
    tenantId,
    warehouseId,
    inboundShipmentId: asnId,
    receivedByPlatformUserId: staff.platformUserId,
    operationKey: `RECEIPT-${randomUUID()}`,
  });
  const receipt = () =>
    db.withOrcaActor(staff, (tx) =>
      tx.inboundReceipt.create({ data: receiptData() }),
    );
  it('shares own receipt with the seller and hides it from other sellers and unassigned operators', async () => {
    const created = await receipt();
    expect(
      await db.withOrcaActor({ ...seller, action: 'execution.read' }, (tx) =>
        tx.inboundReceipt.findFirst({ where: { id: created.id } }),
      ),
    ).toMatchObject({ id: created.id });
    expect(
      await db.withOrcaActor(
        {
          ...seller,
          action: 'execution.read',
          tenantId: '00000100-0000-0000-0000-000000000002',
          sellerUserId: '00000200-0000-0000-0000-000000000003',
        },
        (tx) => tx.inboundReceipt.findFirst({ where: { id: created.id } }),
      ),
    ).toBeNull();
    await expect(
      db.withOrcaActor(
        { ...staff, warehouseId: '00000400-0000-0000-0000-000000000002' },
        (tx) =>
          tx.inboundReceipt.create({
            data: {
              ...receiptData(),
              warehouseId: '00000400-0000-0000-0000-000000000002',
            },
          }),
      ),
    ).rejects.toBeDefined();
  });
  it('deduplicates operation references and prevents seller-owned receipt mutations', async () => {
    const data = receiptData();
    await db.withOrcaActor(staff, (tx) => tx.inboundReceipt.create({ data }));
    await expect(
      db.withOrcaActor(staff, (tx) => tx.inboundReceipt.create({ data })),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      db.withOrcaActor({ ...seller, action: 'execution.create' }, (tx) =>
        tx.inboundReceipt.create({ data: receiptData() }),
      ),
    ).rejects.toBeDefined();
  });
  it('rejects cross-seller ASN references and operator impersonation', async () => {
    await expect(
      db.withOrcaActor(staff, (tx) =>
        tx.inboundReceipt.create({
          data: {
            ...receiptData(),
            tenantId: '00000100-0000-0000-0000-000000000002',
          },
        }),
      ),
    ).rejects.toBeDefined();
    await expect(
      db.withOrcaActor(staff, (tx) =>
        tx.inboundReceipt.create({
          data: {
            ...receiptData(),
            receivedByPlatformUserId: manager.platformUserId,
          },
        }),
      ),
    ).rejects.toBeDefined();
  });
  it('separates discrepancy reporting from manager decisions and does not create stock', async () => {
    const created = await receipt();
    const data = {
      tenantId,
      warehouseId,
      receiptId: created.id,
      discrepancyType: 'SHORT',
      qty: 1,
      reason: 'Synthetic shortage',
      operationKey: `DISC-${randomUUID()}`,
    };
    const discrepancy = await db.withOrcaActor(staff, (tx) =>
      tx.inboundDiscrepancy.create({ data }),
    );
    await expect(
      db.withOrcaActor({ ...staff, action: 'execution.update' }, (tx) =>
        tx.inboundDiscrepancy.update({
          where: { id: discrepancy.id },
          data: {
            status: 'APPROVED',
            approvedByPlatformUserId: staff.platformUserId,
          },
        }),
      ),
    ).rejects.toBeDefined();
    expect(
      await db.withOrcaActor(manager, (tx) =>
        tx.inboundDiscrepancy.update({
          where: { id: discrepancy.id },
          data: {
            status: 'APPROVED',
            approvedByPlatformUserId: manager.platformUserId,
          },
        }),
      ),
    ).toMatchObject({ status: 'APPROVED' });
    await expect(
      db.withOrcaActor(staff, (tx) =>
        tx.inboundDiscrepancy.create({
          data: { ...data, operationKey: randomUUID(), qty: 0 },
        }),
      ),
    ).rejects.toBeDefined();
    await expect(
      db.withOrcaActor(staff, (tx) =>
        tx.inboundDiscrepancy.create({
          data: {
            ...data,
            operationKey: randomUUID(),
            sellerAcknowledgedAt: new Date(),
          },
        }),
      ),
    ).rejects.toBeDefined();
  });
  it('rejects lines from a different ASN and discrepancies from a different receipt', async () => {
    const first = await receipt();
    const second = await receipt();
    const line = await db.withOrcaActor(seller, (tx) =>
      tx.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: asnId,
          productId: '00000500-0000-0000-0000-000000000001',
          declaredQty: 1,
          lineNo: 1,
        },
      }),
    );
    const otherAsn = await db.withOrcaActor(seller, (tx) =>
      tx.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: randomUUID(),
          status: 'DRAFT',
          cartonLabelRefs: [],
          createdByUserId: seller.sellerUserId,
        },
      }),
    );
    const otherLine = await db.withOrcaActor(seller, (tx) =>
      tx.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: otherAsn.id,
          productId: line.productId,
          declaredQty: 1,
          lineNo: 1,
        },
      }),
    );
    const data = {
      tenantId,
      warehouseId,
      receiptId: first.id,
      inboundLineId: line.id,
      lotId: '00000600-0000-0000-0000-000000000001',
      receivedQty: 1,
      acceptedQty: 0,
      quarantinedQty: 0,
      rejectedQty: 0,
      qcState: 'PENDING' as const,
      receivedByPlatformUserId: staff.platformUserId,
      receivedAt: new Date(),
      operationKey: randomUUID(),
    };
    await expect(
      db.withOrcaActor(staff, (tx) =>
        tx.receivingRecord.create({
          data: { ...data, inboundLineId: otherLine.id },
        }),
      ),
    ).rejects.toBeDefined();
    const received = await db.withOrcaActor(staff, (tx) =>
      tx.receivingRecord.create({ data }),
    );
    await expect(
      db.withOrcaActor({ ...seller, action: 'asn.update' }, (tx) =>
        tx.inboundLine.update({
          where: { id: line.id },
          data: { inboundShipmentId: otherAsn.id },
        }),
      ),
    ).rejects.toBeDefined();
    await expect(
      db.withOrcaActor(staff, (tx) =>
        tx.inboundDiscrepancy.create({
          data: {
            tenantId,
            warehouseId,
            receiptId: second.id,
            receivingRecordId: received.id,
            discrepancyType: 'DAMAGED',
            qty: 1,
            reason: 'Synthetic',
            operationKey: randomUUID(),
          },
        }),
      ),
    ).rejects.toBeDefined();
    await expect(
      db.withOrcaActor({ ...staff, action: 'execution.update' }, (tx) =>
        tx.receivingRecord.update({
          where: { id: received.id },
          data: { receiptId: second.id },
        }),
      ),
    ).rejects.toBeDefined();
  });
});
