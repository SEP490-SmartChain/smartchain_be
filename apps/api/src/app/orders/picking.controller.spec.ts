import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PickingService, PickWaveRequestService } from '@orca/allocation';
import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  type AuthPrincipal,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PickingController } from './picking.controller';

const id = '00000000-0000-4000-8000-000000000001',
  warehouseId = '00000000-0000-4000-8000-000000000030';
const manager: AuthPrincipal = {
  userId: id,
  tenantId: null,
  actorScope: 'PLATFORM',
  sessionId: id,
  email: 'synthetic@example.test',
  fullName: 'Synthetic Manager',
  phone: null,
  avatarUrl: null,
  roles: ['WAREHOUSE_MANAGER'],
  permissions: [],
  warehouseIds: [warehouseId],
};
describe('PickingController HTTP authorization and retry contract', () => {
  let app: INestApplication, base: string;
  const iam = { authenticate: jest.fn() },
    picking = {
      sellers: jest.fn(),
      confirm: jest.fn(),
      list: jest.fn(),
      backlog: jest.fn(),
      previewWave: jest.fn(),
      lines: jest.fn(),
      short: jest.fn(),
      replace: jest.fn(),
      presignEvidence: jest.fn(),
      confirmEvidence: jest.fn(),
      downloadEvidence: jest.fn(),
    },
    requests = { request: jest.fn(), status: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PickingController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: PickingService, useValue: picking },
        { provide: PickWaveRequestService, useValue: requests },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: OrcaActionGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/warehouse-ops`;
  });
  afterAll(async () => {
    await app.close();
  });
  it('allows only Staff image upload with bounded MIME, size and checksum metadata', async () => {
    const url = `${base}/pick-lines/${id}/evidence/presign?warehouseId=${warehouseId}`;
    const body = {
      contentType: 'image/png',
      fileSizeBytes: 68,
      sha256: 'a'.repeat(64),
    };
    const send = (value: unknown) =>
      fetch(url, {
        method: 'POST',
        headers: {
          authorization: 'Bearer synthetic',
          'content-type': 'application/json',
        },
        body: JSON.stringify(value),
      });
    iam.authenticate.mockResolvedValue(manager);
    expect((await send(body)).status).toBe(403);
    expect(picking.presignEvidence).not.toHaveBeenCalled();
    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: ['WAREHOUSE_STAFF'],
    });
    for (const patch of [
      { contentType: 'image/svg+xml' },
      { fileSizeBytes: 5242881 },
      { sha256: 'bad' },
      { objectKey: 'forged' },
    ])
      expect((await send({ ...body, ...patch })).status).toBe(400);
    picking.presignEvidence.mockResolvedValue({
      evidenceKey: 'scoped-key',
      upload: {},
    });
    expect((await send(body)).status).toBe(200);
    expect(picking.presignEvidence).toHaveBeenCalledWith(
      id,
      body,
      expect.objectContaining({
        platformUserId: id,
        warehouseId,
        action: 'inventory.update',
      }),
    );
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(manager);
    requests.request.mockResolvedValue({
      requestId: id,
      status: 'PROCESSING',
      waveId: null,
      errorCode: null,
    });
    picking.confirm.mockResolvedValue({
      lineId: id,
      pickedQty: 1,
      remainingQty: 0,
      version: 2,
    });
  });
  const send = (path: string, body: unknown, scope = warehouseId) =>
    fetch(`${base}/${path}?warehouseId=${scope}`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const wave = {
      clientScanId: id,
      assigneeId: id,
      cutoffAt: '2026-10-20T00:00:00.000Z',
    },
    scan = {
      clientScanId: id,
      expectedVersion: 1,
      binScan: 'BIN',
      skuScan: 'SKU',
      lotScan: 'LOT',
      qty: 1,
    };
  it('returns 202 with a durable processing reference and server-derived warehouse context', async () => {
    const response = await send('waves', wave);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { requestId: id, status: 'PROCESSING', waveId: null },
    });
    expect(requests.request).toHaveBeenCalledWith(wave, {
      actorScope: 'PLATFORM',
      platformUserId: id,
      action: 'execution.create',
      warehouseId,
    });
  });
  it('validates and forwards the pick-list continuation cursor', async () => {
    const headers = { authorization: 'Bearer synthetic' };
    expect(
      (
        await fetch(
          `${base}/waves/${id}?warehouseId=${warehouseId}&cursor=invalid`,
          { headers },
        )
      ).status,
    ).toBe(400);
    expect(picking.lines).not.toHaveBeenCalled();
    picking.lines.mockResolvedValue({ id, lines: [], nextCursor: null });
    expect(
      (
        await fetch(
          `${base}/waves/${id}?warehouseId=${warehouseId}&cursor=${id}`,
          { headers },
        )
      ).status,
    ).toBe(200);
    expect(picking.lines).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ action: 'execution.read', warehouseId }),
      id,
      false,
      false,
      undefined,
      false,
    );
  });
  it('scopes display contract opt-in to picking list and detail reads', async () => {
    const headers = { authorization: 'Bearer synthetic' };
    const context = expect.objectContaining({
      action: 'execution.read',
      warehouseId,
    });
    picking.list.mockResolvedValue({ items: [], nextCursor: null });
    picking.lines.mockResolvedValue({ id, lines: [], nextCursor: null });
    const query = `warehouseId=${warehouseId}&displayContract=2`;

    expect((await fetch(`${base}/waves?${query}`, { headers })).status).toBe(
      200,
    );
    expect(
      (await fetch(`${base}/waves/${id}?${query}&scanContract=2`, { headers }))
        .status,
    ).toBe(200);
    expect(picking.list).toHaveBeenCalledWith(
      context,
      undefined,
      true,
      undefined,
    );
    expect(picking.lines).toHaveBeenCalledWith(
      id,
      context,
      undefined,
      true,
      true,
      undefined,
      false,
    );
  });
  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'ORCA_ACCOUNTANT',
    'WAREHOUSE_STAFF',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ])('denies wave creation by %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: [role],
      ...(role.startsWith('SELLER')
        ? { actorScope: 'TENANT', tenantId: id }
        : {}),
    });
    expect((await send('waves', wave)).status).toBe(403);
    expect(requests.request).not.toHaveBeenCalled();
  });
  it('allows only assigned Staff to scan and rejects a forged warehouse', async () => {
    expect((await send(`pick-lines/${id}/confirm`, scan)).status).toBe(403);
    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: ['WAREHOUSE_STAFF'],
    });
    expect((await send(`pick-lines/${id}/confirm`, scan)).status).toBe(200);
    expect((await send(`pick-lines/${id}/confirm`, scan, id)).status).toBe(403);
  });
  it('rejects unknown body fields, invalid identifiers and overlarge quantities before the service', async () => {
    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: ['WAREHOUSE_STAFF'],
    });
    for (const body of [
      { ...scan, warehouseId: id },
      { ...scan, clientScanId: 'bad' },
      { ...scan, qty: 1000001 },
    ])
      expect((await send(`pick-lines/${id}/confirm`, body)).status).toBe(400);
    expect(picking.confirm).not.toHaveBeenCalled();
  });
  it('preserves the 422 scan error code for UI correction', async () => {
    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: ['WAREHOUSE_STAFF'],
    });
    picking.confirm.mockRejectedValue(
      new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'PICK.WRONG_LOT',
        message: 'Wrong lot',
      }),
    );
    const response = await send(`pick-lines/${id}/confirm`, scan);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'PICK.WRONG_LOT' },
    });
  });
  it('returns active warehouse sellers only to assigned Manager or Staff and validates warehouseId', async () => {
    const headers = { authorization: 'Bearer synthetic' };
    const sellerList = [
      { id: '00000000-0000-4000-8000-000000000099', name: 'Shop A' },
    ];
    picking.sellers.mockResolvedValue(sellerList);

    expect(
      (await fetch(`${base}/sellers?warehouseId=bad`, { headers })).status,
    ).toBe(403);
    expect(picking.sellers).not.toHaveBeenCalled();

    const managerRes = await fetch(
      `${base}/sellers?warehouseId=${warehouseId}`,
      { headers },
    );
    expect(managerRes.status).toBe(200);
    expect(await managerRes.json()).toMatchObject({
      success: true,
      data: sellerList,
    });

    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: ['WAREHOUSE_STAFF'],
    });
    expect(
      (await fetch(`${base}/sellers?warehouseId=${warehouseId}`, { headers }))
        .status,
    ).toBe(200);

    for (const role of ['OPS_DISPATCHER', 'SELLER_OWNER']) {
      iam.authenticate.mockResolvedValue({
        ...manager,
        roles: [role],
        ...(role.startsWith('SELLER')
          ? { actorScope: 'TENANT', tenantId: id }
          : {}),
      });
      expect(
        (await fetch(`${base}/sellers?warehouseId=${warehouseId}`, { headers }))
          .status,
      ).toBe(403);
    }
  });
  it('validates and forwards sellerId across waves, backlog, lines, preview, and wave creation', async () => {
    const headers = { authorization: 'Bearer synthetic' };
    const sellerId = '00000000-0000-4000-8000-000000000088';
    const readContext = expect.objectContaining({
      action: 'execution.read',
      warehouseId,
    });
    picking.list.mockResolvedValue({ items: [], nextCursor: null });
    picking.backlog.mockResolvedValue({
      lines: [],
      nextCursor: null,
      pageTotals: { lines: 0, readyLines: 0, blockedLines: 0 },
    });
    picking.lines.mockResolvedValue({ id, lines: [], nextCursor: null });
    picking.previewWave.mockResolvedValue({
      parcelLimit: 20,
      proposedParcels: 1,
      proposedOrders: 1,
      proposedLines: 1,
      firstParcelTooLarge: false,
      candidateScanLimitReached: false,
    });

    expect(
      (
        await fetch(`${base}/waves?warehouseId=${warehouseId}&sellerId=bad`, {
          headers,
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await fetch(
          `${base}/waves?warehouseId=${warehouseId}&sellerId=${sellerId}`,
          { headers },
        )
      ).status,
    ).toBe(200);
    expect(picking.list).toHaveBeenCalledWith(
      readContext,
      undefined,
      false,
      sellerId,
    );

    expect(
      (
        await fetch(
          `${base}/backlog?warehouseId=${warehouseId}&sellerId=${sellerId}`,
          { headers },
        )
      ).status,
    ).toBe(200);
    expect(picking.backlog).toHaveBeenCalledWith(
      readContext,
      undefined,
      sellerId,
    );

    expect(
      (
        await fetch(
          `${base}/waves/${id}?warehouseId=${warehouseId}&sellerId=${sellerId}`,
          { headers },
        )
      ).status,
    ).toBe(200);
    expect(picking.lines).toHaveBeenCalledWith(
      id,
      readContext,
      undefined,
      false,
      false,
      sellerId,
      false,
    );

    expect(
      (
        await send('waves/preview', {
          cutoffAt: wave.cutoffAt,
          maxParcels: 20,
          sellerId: 'bad',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send('waves/preview', {
          cutoffAt: wave.cutoffAt,
          maxParcels: 20,
          sellerId,
        })
      ).status,
    ).toBe(200);
    expect(picking.previewWave).toHaveBeenCalledWith(
      { cutoffAt: wave.cutoffAt, maxParcels: 20, sellerId },
      readContext,
    );

    expect((await send('waves', { ...wave, sellerId: 'bad' })).status).toBe(
      400,
    );
    expect((await send('waves', { ...wave, sellerId })).status).toBe(202);
    expect(requests.request).toHaveBeenCalledWith(
      { ...wave, sellerId },
      expect.objectContaining({
        action: 'execution.create',
        warehouseId,
      }),
    );
  });
  it('forwards includeBookingFailure=1 only when explicitly requested and preserves role boundaries', async () => {
    const headers = { authorization: 'Bearer synthetic' };
    const readContext = expect.objectContaining({
      action: 'execution.read',
      warehouseId,
    });
    picking.lines.mockResolvedValue({
      id,
      lines: [
        {
          id,
          version: 1,
          fulfillmentOrderId: id,
          orderCode: 'ORCA-1',
          parcelNo: 2,
          sku: 'SKU-1',
          productName: 'Item 1',
          binCode: 'BIN-1',
          lotCode: 'LOT-1',
          pickedQty: 100,
          remainingQty: 0,
          shortage: null,
          bookingFailed: true,
        },
      ],
      nextCursor: null,
    });

    const managerRes = await fetch(
      `${base}/waves/${id}?warehouseId=${warehouseId}&includeBookingFailure=1`,
      { headers },
    );
    expect(managerRes.status).toBe(200);
    expect(await managerRes.json()).toMatchObject({
      success: true,
      data: {
        lines: [{ fulfillmentOrderId: id, bookingFailed: true }],
      },
    });
    expect(picking.lines).toHaveBeenLastCalledWith(
      id,
      readContext,
      undefined,
      false,
      false,
      undefined,
      true,
    );

    iam.authenticate.mockResolvedValue({
      ...manager,
      roles: ['WAREHOUSE_STAFF'],
    });
    expect(
      (
        await fetch(
          `${base}/waves/${id}?warehouseId=${warehouseId}&includeBookingFailure=1`,
          { headers },
        )
      ).status,
    ).toBe(200);
    expect(picking.lines).toHaveBeenLastCalledWith(
      id,
      readContext,
      undefined,
      false,
      false,
      undefined,
      true,
    );

    for (const rawFlag of ['0', 'true', 'invalid']) {
      expect(
        (
          await fetch(
            `${base}/waves/${id}?warehouseId=${warehouseId}&includeBookingFailure=${rawFlag}`,
            { headers },
          )
        ).status,
      ).toBe(200);
      expect(picking.lines).toHaveBeenLastCalledWith(
        id,
        readContext,
        undefined,
        false,
        false,
        undefined,
        false,
      );
    }

    for (const role of ['OPS_DISPATCHER', 'SELLER_OWNER']) {
      iam.authenticate.mockResolvedValue({
        ...manager,
        roles: [role],
        ...(role.startsWith('SELLER')
          ? { actorScope: 'TENANT', tenantId: id }
          : {}),
      });
      expect(
        (
          await fetch(
            `${base}/waves/${id}?warehouseId=${warehouseId}&includeBookingFailure=1`,
            { headers },
          )
        ).status,
      ).toBe(403);
    }
  });
});
