import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { WarehouseLayoutService } from '@smartchain/catalog';
import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  type AuthPrincipal,
} from '@smartchain/iam';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { WarehouseLayoutController } from './warehouse-layout.controller';

const userId = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000030';
const admin: AuthPrincipal = {
  userId,
  tenantId: null,
  actorScope: 'PLATFORM',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'orca@example.test',
  fullName: 'ORCA Admin',
  phone: null,
  avatarUrl: null,
  roles: ['ORCA_ADMIN'],
  permissions: [],
};
const manager: AuthPrincipal = {
  ...admin,
  roles: ['WAREHOUSE_MANAGER'],
  warehouseIds: [warehouseId],
};
const seller: AuthPrincipal = {
  ...admin,
  tenantId: '00000000-0000-4000-8000-000000000002',
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
};

describe('WarehouseLayoutController ORCA HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const warehouse = {
    listZones: jest.fn(),
    createZone: jest.fn(),
    updateZone: jest.fn(),
    listBins: jest.fn(),
    createBin: jest.fn(),
    bulkBins: jest.fn(),
    updateBin: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WarehouseLayoutController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: WarehouseLayoutService, useValue: warehouse },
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
    app.setGlobalPrefix('api');
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/warehouses`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(manager);
    warehouse.createZone.mockResolvedValue({
      id: warehouseId,
      warehouseId,
      code: 'A',
      zoneType: 'STORAGE',
      isActive: true,
      updatedAt: new Date(),
    });
    warehouse.listZones.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    warehouse.bulkBins.mockResolvedValue([
      { id: warehouseId, code: 'DN-A-03-02-01', barcode: 'DN-A-03-02-01' },
    ]);
  });
  function request(
    path = '',
    method = 'GET',
    body?: unknown,
    authenticated = true,
  ): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(authenticated ? { authorization: 'Bearer synthetic-access' } : {}),
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  const zoneBody = { code: 'A', zoneType: 'STORAGE', isActive: true };
  const bulkBody = {
    zoneId: warehouseId,
    maxWeightG: '100000',
    maxVolumeM3: '1.5',
    aisleStart: 3,
    aisleCount: 1,
    rackStart: 2,
    rackCount: 1,
    levelStart: 1,
    levelCount: 2,
  };
  it('creates platform layout with context derived only from the authenticated actor and URL', async () => {
    const response = await request(`/${warehouseId}/zones`, 'POST', zoneBody);
    expect(response.status).toBe(201);
    expect(warehouse.createZone).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: userId,
        action: 'warehouse_layout.create',
        warehouseId,
      },
      warehouseId,
      expect.objectContaining(zoneBody),
    );
    expect(
      (
        await request(`/${warehouseId}/zones`, 'POST', {
          ...zoneBody,
          tenantId: seller.tenantId,
        })
      ).status,
    ).toBe(400);
  });
  it('returns pagination metadata and preserves the requested warehouse scope', async () => {
    iam.authenticate.mockResolvedValue(admin);
    const response = await request(`/${warehouseId}/zones?limit=20`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [],
      meta: { pagination: { limit: 20 } },
    });
    expect(warehouse.listZones).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'PLATFORM',
        platformUserId: admin.userId,
        warehouseId,
        action: 'warehouse_layout.read',
      }),
      warehouseId,
      expect.objectContaining({ limit: 20 }),
    );
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'OPS_DISPATCHER',
    'ORCA_ADMIN',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ])('denies direct zone/bin write attempts by %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...admin,
      roles: [role],
      ...(role.startsWith('SELLER')
        ? { actorScope: 'TENANT', tenantId: seller.tenantId }
        : {}),
    });
    expect(
      (await request(`/${warehouseId}/zones`, 'POST', zoneBody)).status,
    ).toBe(403);
    expect(
      (await request(`/${warehouseId}/bins/bulk`, 'POST', bulkBody)).status,
    ).toBe(403);
    expect(warehouse.createZone).not.toHaveBeenCalled();
    expect(warehouse.bulkBins).not.toHaveBeenCalled();
  });
  it('denies Manager layout reads and writes after assignment is removed', async () => {
    iam.authenticate.mockResolvedValue({ ...manager, warehouseIds: [] });
    expect((await request(`/${warehouseId}/zones`)).status).toBe(403);
    expect(
      (await request(`/${warehouseId}/zones`, 'POST', zoneBody)).status,
    ).toBe(403);
    expect(warehouse.listZones).not.toHaveBeenCalled();
  });
  it('returns the bulk array envelope and rejects malformed capacity before persistence', async () => {
    const response = await request(
      `/${warehouseId}/bins/bulk`,
      'POST',
      bulkBody,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [{ barcode: 'DN-A-03-02-01' }],
    });
    expect(
      (
        await request(`/${warehouseId}/bins/bulk`, 'POST', {
          ...bulkBody,
          maxWeightG: 100000,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(`/${warehouseId}/bins/bulk`, 'POST', {
          ...bulkBody,
          aisleCount: 0,
        })
      ).status,
    ).toBe(400);
    expect((await request('/not-a-uuid/zones', 'POST', zoneBody)).status).toBe(
      403,
    );
  });
});
