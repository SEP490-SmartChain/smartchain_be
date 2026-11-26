import { HttpException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';

import { type AuthPrincipal } from '@orca/iam';

import { MobileInboundController } from './mobile-inbound.controller';
import { MobileInboundServiceAdapter } from './mobile-inbound.service-adapter';

const WAREHOUSE_ID = '00000400-0000-4000-8000-000000000001';
const ASN_ID = '00000500-0000-4000-8000-000000000001';
const STAFF_ID = '00000200-0000-4000-8000-000000000011';

const principal: AuthPrincipal = {
  userId: STAFF_ID,
  tenantId: null,
  actorScope: 'PLATFORM',
  email: 'staff@orca.local',
  fullName: 'Warehouse Staff',
  phone: null,
  avatarUrl: null,
  roles: ['WAREHOUSE_STAFF'],
  permissions: [],
  warehouseIds: [WAREHOUSE_ID],
  sessionId: '99999999-9999-4999-8999-999999999999',
};

interface StubAdapter {
  lookup: jest.Mock;
  lookupBin: jest.Mock;
  startInspection: jest.Mock;
  presignEvidence: jest.Mock;
  confirmEvidence: jest.Mock;
  listEvidence: jest.Mock;
  submitCount: jest.Mock;
  confirmPutaway: jest.Mock;
  preparePutaway: jest.Mock;
}

describe('MobileInboundController', () => {
  let controller: MobileInboundController;
  let adapter: StubAdapter;

  beforeEach(async () => {
    adapter = {
      lookup: jest.fn(),
      lookupBin: jest.fn(),
      startInspection: jest.fn(),
      presignEvidence: jest.fn(),
      confirmEvidence: jest.fn(),
      listEvidence: jest.fn(),
      submitCount: jest.fn(),
      confirmPutaway: jest.fn(),
      preparePutaway: jest.fn(),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [MobileInboundController],
      providers: [{ provide: MobileInboundServiceAdapter, useValue: adapter }],
    }).compile();
    controller = moduleRef.get(MobileInboundController);
  });

  it('forwards the authenticated principal and scanned ASN code', async () => {
    adapter.lookup.mockResolvedValue({
      asnId: ASN_ID,
      asnCode: 'ASN-2026-0800',
      externalReference: null,
      sellerName: 'Shop',
      warehouseId: WAREHOUSE_ID,
      status: 'SUBMITTED',
      cartonCount: 2,
      asnVersion: 1,
      receiptId: null,
      receiptVersion: null,
      lines: [],
    });

    const result = await controller.lookup(
      principal,
      WAREHOUSE_ID,
      'ASN-2026-0800',
    );

    expect(result.asnCode).toBe('ASN-2026-0800');
    expect(adapter.lookup).toHaveBeenCalledWith(
      principal,
      WAREHOUSE_ID,
      'ASN-2026-0800',
    );
  });

  it('validates putaway preparation and forwards retry only when requested', async () => {
    adapter.preparePutaway.mockResolvedValue({
      status: 'WAITING',
      reason: 'PLANNING',
    });
    await expect(
      controller.preparePutaway(principal, WAREHOUSE_ID, ASN_ID, {
        retryFailed: true,
      }),
    ).resolves.toMatchObject({ status: 'WAITING' });
    expect(adapter.preparePutaway).toHaveBeenCalledWith(
      principal,
      WAREHOUSE_ID,
      ASN_ID,
      true,
    );
    expect(() =>
      controller.preparePutaway(principal, WAREHOUSE_ID, ASN_ID, {
        retryFailed: 'true',
      }),
    ).toThrow('retryFailed');
  });

  it('forwards the scanned bin code', async () => {
    adapter.lookupBin.mockResolvedValue({
      binId: '00000420-0000-4000-8000-000000000001',
      binCode: 'BIN-A01',
      barcode: 'QR-BIN-A01',
      warehouseId: WAREHOUSE_ID,
      zoneId: '00000410-0000-4000-8000-000000000001',
      zoneCode: 'ZONE-A',
      zoneType: 'STORAGE',
      availableWeightG: 100,
      availableVolumeM3: '1.000000',
    });

    const result = await controller.lookupBin(
      principal,
      WAREHOUSE_ID,
      'QR-BIN-A01',
    );

    expect(result.binCode).toBe('BIN-A01');
    expect(adapter.lookupBin).toHaveBeenCalledWith(
      principal,
      WAREHOUSE_ID,
      'QR-BIN-A01',
    );
  });

  it('rejects a malformed start-inspection body before the adapter', async () => {
    await expectHttpError(
      controller.startInspection(principal, WAREHOUSE_ID, ASN_ID, {
        expectedAsnVersion: 1,
      }),
      400,
      'INBOUND.MOBILE_INVALID_INPUT',
    );
    expect(adapter.startInspection).not.toHaveBeenCalled();
  });

  it('parses presign input and forwards it unchanged', async () => {
    adapter.presignEvidence.mockResolvedValue({
      evidenceId: '00000530-0000-4000-8000-000000000001',
      uploadUrl: 'https://uploads.orca.local/evidence',
      method: 'PUT',
      expiresInSeconds: 900,
      objectKey: 'evidence/object.mp4',
    });
    const body = {
      operationKey: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      contentType: 'video/mp4',
      fileSizeBytes: 1024,
      sha256: 'a'.repeat(64),
      note: 'Mở kiện',
      expectedRound: 1,
    };

    await controller.presignEvidence(principal, WAREHOUSE_ID, ASN_ID, body);

    expect(adapter.presignEvidence).toHaveBeenCalledWith(
      principal,
      WAREHOUSE_ID,
      ASN_ID,
      body,
    );
  });

  it('parses a multi-line count body and forwards the typed DTO', async () => {
    adapter.submitCount.mockResolvedValue({
      asnId: ASN_ID,
      receiptId: '00000520-0000-4000-8000-000000000001',
      receiptVersion: 2,
      outcome: 'DISCREPANCY',
      receiptStatus: 'AWAITING_SELLER_CONFIRMATION',
      videoEvidenceId: '00000530-0000-4000-8000-000000000001',
      sellerNotified: true,
      countedByUserId: STAFF_ID,
      countedAt: '2026-11-15T10:00:00.000Z',
      lines: [],
    });
    const body = {
      operationKey: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      expectedReceiptVersion: 1,
      videoEvidenceId: '00000530-0000-4000-8000-000000000001',
      outcome: 'DISCREPANCY',
      discrepancyNote: 'Thiếu 50 áo',
      lines: [
        {
          inboundLineId: '00000510-0000-4000-8000-000000000001',
          actualReceivedQty: 750,
          lotCode: 'LOT-SHIRT-202611',
        },
      ],
    };

    await controller.submitCount(principal, WAREHOUSE_ID, ASN_ID, body);

    expect(adapter.submitCount).toHaveBeenCalledWith(
      principal,
      WAREHOUSE_ID,
      ASN_ID,
      {
        operationKey: body.operationKey,
        expectedReceiptVersion: 1,
        videoEvidenceId: body.videoEvidenceId,
        outcome: 'DISCREPANCY',
        discrepancyNote: 'Thiếu 50 áo',
        lines: [
          {
            inboundLineId: '00000510-0000-4000-8000-000000000001',
            actualReceivedQty: 750,
            lotCode: 'LOT-SHIRT-202611',
            manufacturedOn: undefined,
            expiresOn: undefined,
            lineNote: undefined,
          },
        ],
      },
    );
  });

  it('parses confirm-putaway input and forwards it', async () => {
    adapter.confirmPutaway.mockResolvedValue({
      asnId: ASN_ID,
      asnCode: 'ASN-2026-0800',
      receiptId: '00000520-0000-4000-8000-000000000001',
      receiptVersion: 3,
      receiptStatus: 'COMPLETED',
      asnStatus: 'COMPLETED',
      binId: '00000420-0000-4000-8000-000000000001',
      binCode: 'BIN-A01',
      putawayByUserId: STAFF_ID,
      putawayAt: '2026-11-15T10:00:00.000Z',
      sellerNotificationQueued: false,
      effects: [],
    });

    await controller.confirmPutaway(principal, WAREHOUSE_ID, ASN_ID, {
      operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      expectedReceiptVersion: 2,
      scannedBinCode: 'QR-BIN-A01',
    });

    expect(adapter.confirmPutaway).toHaveBeenCalledWith(
      principal,
      WAREHOUSE_ID,
      ASN_ID,
      {
        operationKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        expectedReceiptVersion: 2,
        scannedBinCode: 'QR-BIN-A01',
      },
    );
  });
});

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error('Expected the controller to throw an HttpException.');
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    if (error instanceof HttpException) {
      expect(error.getStatus()).toBe(status);
      expect(error.getResponse()).toMatchObject({ code });
    }
  }
}
