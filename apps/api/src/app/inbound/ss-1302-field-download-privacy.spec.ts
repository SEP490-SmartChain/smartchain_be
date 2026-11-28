import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type OrcaRole,
} from '@orca/iam';
import {
  AsnArrivalService,
  AsnService,
  ReceiptCountService,
  ReceiptEvidenceService,
} from '@orca/inventory';
import { EvidenceStorage, UploadRateLimiter } from '@orca/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReceiptEvidenceController } from './receipt-evidence.controller';
import { WarehouseAsnsController } from './warehouse-asns.controller';

const id = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const foreignId = '00000000-0000-4000-8000-000000000003';
const productId = '00000000-0000-4000-8000-000000000004';
const submittedPolicy = {
  source: 'SUBMITTED_SNAPSHOT',
  trackLot: true,
  manufactureRequired: false,
  trackExpiry: true,
  shelfLifeDays: 365,
  minInboundShelfLifePct: 80,
  minOutboundDays: 30,
  nearExpiryDays: 60,
};
const now = new Date('2026-10-13T00:00:00Z');
const ROLES: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
];
const privateFields = {
  codAmount: 'synthetic-cod-marker',
  orderValue: 'synthetic-value-marker',
  invoice: { number: 'synthetic-invoice-marker' },
  apiSecret: 'synthetic-secret-marker',
  recipientPhone: 'synthetic-recipient-marker',
};

function envelopeData(value: unknown): unknown {
  if (value !== null && typeof value === 'object' && 'data' in value)
    return value.data;
  throw new Error('Expected an API data envelope');
}

function actor(role: OrcaRole): AuthPrincipal {
  const isSeller = role === 'SELLER_OWNER' || role === 'SELLER_STAFF';
  return {
    userId: id,
    sessionId: id,
    tenantId: isSeller ? id : null,
    actorScope: isSeller ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    warehouseIds: [warehouseId],
    email: 'privacy@example.test',
    fullName: 'Synthetic privacy actor',
    phone: null,
    avatarUrl: null,
  };
}

function receipt() {
  return {
    ...privateFields,
    id,
    version: 2,
    receivingRound: 1,
    reviews: [],
    status: 'RECEIVING',
    asn: {
      ...privateFields,
      id,
      asnCode: 'ASN-TEST',
      cartonCount: 20,
      status: 'RECEIVING',
      orcaInboundLineInboundShipmentId: [
        {
          ...privateFields,
          id,
          lineNo: 1,
          productId,
          declaredQty: 10,
          declaredLotCode: 'synthetic-seller-lot',
          declaredExpiryOn: new Date('2028-01-01'),
          orcaProduct: {
            ...privateFields,
            sku: 'SKU-TEST',
            name: 'Test goods',
            trackLot: true,
            manufactureRequired: true,
            trackExpiry: true,
            shelfLifeDays: 180,
            minInboundShelfLifePct: new Prisma.Decimal(25),
          },
        },
      ],
    },
    counts: [
      {
        ...privateFields,
        id,
        receiptId: id,
        receivingRound: 1,
        inboundLineId: id,
        receivedQty: 2,
        receiptVersion: 1,
        countedAt: now,
        actorPlatformUserId: foreignId,
        payloadHash: 'synthetic-hash',
        records: [
          {
            ...privateFields,
            id,
            receivedQty: 2,
            quarantinedQty: 0,
            qcState: 'PENDING',
            orcaLot: {
              ...privateFields,
              id,
              lotCode: 'LOT-TEST',
              codeSource: 'PACKAGING',
              manufacturedOn: now,
              expiresOn: new Date('2027-10-13T00:00:00Z'),
              status: 'SELLABLE',
            },
          },
        ],
      },
    ],
  };
}

function photo(verifiedAt: Date | null = now) {
  return {
    ...privateFields,
    id,
    tenantId: foreignId,
    warehouseId,
    receivingRecordId: id,
    uploadedByPlatformUserId: foreignId,
    operationKey: foreignId,
    objectKey: 'synthetic/private/receipt-photo.png',
    sha256: 'a'.repeat(64),
    contentType: 'image/png',
    fileSizeBytes: 68,
    createdAt: now,
    verifiedAt,
  };
}

// Real controllers, guards, services and projections; only DB and storage ports
// are faked. Row isolation is separately verified by the disposable SQL suite.
describe('SS-1302 field and private-download HTTP contracts', () => {
  let app: INestApplication;
  let base: string;
  const iam = { authenticate: jest.fn() };
  const asns = { get: jest.fn(), list: jest.fn() };
  const tx = {
    $queryRaw: jest.fn(),
    inboundReceipt: { findFirst: jest.fn() },
    receivingRecord: { findFirst: jest.fn() },
    receiptEvidence: { findMany: jest.fn(), findFirst: jest.fn() },
  };
  const db = {
    withOrcaContext: jest.fn(
      (
        _context: OrcaRlsContext,
        run: (client: typeof tx) => Promise<unknown>,
      ) => run(tx),
    ),
  };
  const storage = { signDownload: jest.fn() };
  const headers = { authorization: 'Bearer synthetic-privacy-token' };
  const evidencePath = `/v1/warehouses/${warehouseId}/asns/${id}/receiving/records/${id}/evidence`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WarehouseAsnsController, ReceiptEvidenceController],
      providers: [
        ReceiptCountService,
        ReceiptEvidenceService,
        I18nMessageService,
        { provide: IamService, useValue: iam },
        { provide: PrismaService, useValue: db },
        { provide: EvidenceStorage, useValue: storage },
        { provide: UploadRateLimiter, useValue: {} },
        { provide: AsnService, useValue: asns },
        { provide: AsnArrivalService, useValue: {} },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    })
      .useMocker(() => ({ now: () => now }))
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(actor('WAREHOUSE_STAFF'));
    tx.inboundReceipt.findFirst.mockResolvedValue(receipt());
    tx.$queryRaw.mockResolvedValue([{ productId, policy: submittedPolicy }]);
    tx.receivingRecord.findFirst.mockResolvedValue({
      id,
      tenantId: foreignId,
      warehouseId,
      receiptId: id,
      qcState: 'PENDING',
      orcaCount: { receivingRound: 1 },
      orcaReceipt: {
        status: 'RECEIVING',
        receivingRound: 1,
        asn: { status: 'RECEIVING' },
      },
    });
    tx.receiptEvidence.findMany.mockResolvedValue([photo()]);
    tx.receiptEvidence.findFirst.mockResolvedValue(photo());
    const asn = {
      ...privateFields,
      id,
      warehouseId,
      asnCode: 'ASN-TEST',
      status: 'RECEIVING',
      tenantId: foreignId,
      arrivedAt: now,
      version: 1,
      receiptIds: [id],
      externalReference: 'synthetic-private-reference',
      createdByUserId: foreignId,
      lines: [
        {
          ...privateFields,
          id,
          lineNo: 1,
          sku: 'SKU-TEST',
          productName: 'Test goods',
          receivedQty: 2,
          declaredQty: 999,
          declaredLotCode: 'synthetic-blind-declaration',
        },
      ],
    };
    asns.get.mockResolvedValue(asn);
    asns.list.mockResolvedValue({
      items: [asn],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    storage.signDownload.mockResolvedValue({
      downloadUrl: 'https://storage.example.test/synthetic-signed-photo',
      expiresInSeconds: 300,
    });
  });

  it.each(ROLES)(
    'enforces the warehouse ASN read projection for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const detail = await fetch(
        `${base}/v1/warehouses/${warehouseId}/asns/${id}`,
        { headers },
      );
      const list = await fetch(`${base}/v1/warehouses/${warehouseId}/asns`, {
        headers,
      });
      const allowed = role !== 'ORCA_ACCOUNTANT';
      expect(detail.status).toBe(allowed ? 200 : 403);
      expect(list.status).toBe(allowed ? 200 : 403);
      if (!allowed) {
        expect(asns.get).not.toHaveBeenCalled();
        expect(asns.list).not.toHaveBeenCalled();
        return;
      }
      const expected = {
        id,
        warehouseId,
        asnCode: 'ASN-TEST',
        status: 'RECEIVING',
        reinspectionRequired: false,
        arrivedAt: now.toISOString(),
        expectedArrivalAt: null,
        version: 1,
        receiptIds: [id],
        lines: [
          {
            id,
            lineNo: 1,
            sku: 'SKU-TEST',
            productName: 'Test goods',
            receivedQty: 2,
          },
        ],
      };
      expect(envelopeData(await detail.json())).toEqual(expected);
      expect(envelopeData(await list.json())).toEqual([expected]);
    },
  );

  it.each(ROLES)(
    'enforces private photo download permissions for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const response = await fetch(`${base}${evidencePath}/${id}/download`, {
        headers,
      });
      const allowed =
        role === 'WAREHOUSE_STAFF' || role === 'WAREHOUSE_MANAGER';
      expect(response.status).toBe(allowed ? 200 : 403);
      if (allowed) {
        expect(await response.json()).toMatchObject({
          success: true,
          data: {
            id,
            downloadUrl: 'https://storage.example.test/synthetic-signed-photo',
            expiresInSeconds: 300,
          },
        });
        expect(storage.signDownload).toHaveBeenCalledWith(
          'synthetic/private/receipt-photo.png',
        );
      } else {
        expect(db.withOrcaContext).not.toHaveBeenCalled();
        expect(storage.signDownload).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'] as const)(
    'returns seller quantities and actual counts without private fields to %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const response = await fetch(
        `${base}/v1/warehouses/${warehouseId}/asns/${id}/receiving`,
        { headers },
      );
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ success: true });
      expect(envelopeData(body)).toEqual({
        receiptId: id,
        version: 2,
        receivingRound: 1,
        lastReview: null,
        status: 'RECEIVING',
        asnId: id,
        asnCode: 'ASN-TEST',
        cartonCount: 20,
        asnStatus: 'RECEIVING',
        lines: [
          {
            id,
            lineNo: 1,
            sku: 'SKU-TEST',
            productName: 'Test goods',
            declaredQty: 10,
            trackLot: true,
            manufactureRequired: false,
            trackExpiry: true,
            shelfLifeDays: 365,
            minInboundShelfLifePct: 80,
            count: {
              id,
              receiptId: id,
              inboundLineId: id,
              receivedQty: 2,
              receiptVersion: 1,
              countedAt: now.toISOString(),
              lots: [
                {
                  recordId: id,
                  lotId: id,
                  lotCode: 'LOT-TEST',
                  lotCodeSource: 'PACKAGING',
                  receivedQty: 2,
                  quarantinedQty: 0,
                  qcState: 'PENDING',
                  manufacturedOn: '2026-10-13',
                  expiresOn: '2027-10-13',
                  lotStatus: 'SELLABLE',
                },
              ],
            },
          },
        ],
      });
      for (const marker of [
        'synthetic-cod-marker',
        'synthetic-value-marker',
        'synthetic-invoice-marker',
        'synthetic-secret-marker',
        'synthetic-recipient-marker',
        'synthetic-hash',
        'synthetic-seller-lot',
      ]) {
        expect(JSON.stringify(body)).not.toContain(marker);
      }
      expect(db.withOrcaContext).toHaveBeenCalledWith(
        {
          actorScope: 'PLATFORM',
          platformUserId: id,
          warehouseId,
          action: 'asn.read',
        },
        expect.any(Function),
      );
    },
  );

  it('exposes the submitted policy source only on the explicit receiving contract', async () => {
    const response = await fetch(
      `${base}/v1/warehouses/${warehouseId}/asns/${id}/receiving?policyContract=2`,
      { headers },
    );

    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(envelopeData(body)).toMatchObject({
      lines: [
        {
          productId,
          policySource: submittedPolicy.source,
          manufactureRequired: false,
          shelfLifeDays: 365,
          minInboundShelfLifePct: 80,
          minOutboundDays: 30,
          nearExpiryDays: 60,
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('synthetic-secret-marker');
    expect(JSON.stringify(body)).not.toContain('synthetic-recipient-marker');
  });

  it.each(['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'] as const)(
    'keeps declarations visible before %s has any saved count',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      tx.inboundReceipt.findFirst.mockResolvedValue({
        ...receipt(),
        counts: [],
      });

      const response = await fetch(
        `${base}/v1/warehouses/${warehouseId}/asns/${id}/receiving`,
        { headers },
      );

      expect(response.status).toBe(200);
      expect(envelopeData(await response.json())).toMatchObject({
        cartonCount: 20,
        lines: [{ declaredQty: 10, count: null }],
      });
    },
  );

  it.each(['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'] as const)(
    'returns an exact photo field allowlist to %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const response = await fetch(`${base}${evidencePath}`, { headers });
      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      expect(envelopeData(body)).toEqual({
        items: [
          {
            id,
            receivingRecordId: id,
            contentType: 'image/png',
            fileSizeBytes: 68,
            createdAt: now.toISOString(),
            verifiedAt: now.toISOString(),
            canDelete: false,
          },
        ],
      });
    },
  );

  it('does not sign a file after the warehouse assignment is revoked', async () => {
    expect(
      (await fetch(`${base}${evidencePath}/${id}/download`, { headers }))
        .status,
    ).toBe(200);
    storage.signDownload.mockClear();
    db.withOrcaContext.mockClear();
    iam.authenticate.mockResolvedValue({
      ...actor('WAREHOUSE_STAFF'),
      warehouseIds: [],
    });
    expect(
      (await fetch(`${base}${evidencePath}/${id}/download`, { headers }))
        .status,
    ).toBe(403);
    expect(db.withOrcaContext).not.toHaveBeenCalled();
    expect(storage.signDownload).not.toHaveBeenCalled();
  });

  it('does not sign a file for an unassigned warehouse', async () => {
    expect(
      (
        await fetch(
          `${base}${evidencePath.replace(warehouseId, foreignId)}/${id}/download`,
          { headers },
        )
      ).status,
    ).toBe(403);
    expect(db.withOrcaContext).not.toHaveBeenCalled();
    expect(storage.signDownload).not.toHaveBeenCalled();
  });

  it.each(['record', 'photo'] as const)(
    'does not sign when a scoped %s lookup returns no row',
    async (missing) => {
      if (missing === 'record')
        tx.receivingRecord.findFirst.mockResolvedValue(null);
      else tx.receiptEvidence.findFirst.mockResolvedValue(null);
      expect(
        (await fetch(`${base}${evidencePath}/${id}/download`, { headers }))
          .status,
      ).toBe(404);
      expect(storage.signDownload).not.toHaveBeenCalled();
      expect(tx.receivingRecord.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id,
            warehouseId,
            countId: { not: null },
            orcaReceipt: { inboundShipmentId: id },
          },
        }),
      );
      if (missing === 'photo')
        expect(tx.receiptEvidence.findFirst).toHaveBeenCalledWith({
          where: { id, receivingRecordId: id, warehouseId, deletedAt: null },
        });
    },
  );

  it('does not sign an unverified photo', async () => {
    tx.receiptEvidence.findFirst.mockResolvedValue(photo(null));
    expect(
      (await fetch(`${base}${evidencePath}/${id}/download`, { headers }))
        .status,
    ).toBe(409);
    expect(storage.signDownload).not.toHaveBeenCalled();
  });

  it('rejects an arbitrary storage key and anonymous downloads before storage access', async () => {
    expect(
      (
        await fetch(`${base}${evidencePath}/arbitrary-object-key/download`, {
          headers,
        })
      ).status,
    ).toBe(400);
    expect((await fetch(`${base}${evidencePath}/${id}/download`)).status).toBe(
      401,
    );
    expect(storage.signDownload).not.toHaveBeenCalled();
    expect(db.withOrcaContext).not.toHaveBeenCalled();
  });
});
