import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  type Warehouse,
  type WarehousePage,
  WarehouseService,
} from '@smartchain/catalog';
import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  type AuthPrincipal,
} from '@smartchain/iam';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { WarehouseController } from './warehouse.controller';

const tenantId = '00000000-0000-4000-8000-000000000002';
const warehouseId = '00000000-0000-4000-8000-000000000030';

const sellerOwner: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId,
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'owner@orca.test',
  fullName: 'Seller Owner',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};

const orcaAdmin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000011',
  tenantId: null,
  sessionId: '00000000-0000-4000-8000-000000000013',
  actorScope: 'PLATFORM',
  email: 'admin@orca.test',
  fullName: 'ORCA Admin',
  phone: null,
  avatarUrl: null,
  roles: ['ORCA_ADMIN'],
  permissions: [],
};

const sampleWarehouse: Warehouse = {
  region: 'NORTH',
  timeZone: 'Asia/Ho_Chi_Minh',
  cutoffMinute: 840,
  operatingStartMinute: 480,
  operatingEndMinute: 1080,
  version: 1,
  id: warehouseId,
  tenantId: null,
  code: 'HN-HUB',
  name: 'Hanoi Central Hub',
  address: '123 Pham Van Dong, Hanoi',
  provinceCode: '01',
  districtCode: null,
  wardCode: '00001',
  latitude: 21.0285,
  longitude: 105.8542,
  dailyCapacity: 5000,
  priority: 10,
  status: 'ACTIVE',
  contactName: 'Manager',
  contactPhone: '0901234567',
  contactEmail: 'hub@orca.test',
  createdAt: new Date('2026-09-01T00:00:00.000Z'),
  updatedAt: new Date('2026-09-01T00:00:00.000Z'),
};

const samplePage: WarehousePage = {
  items: [sampleWarehouse],
  pagination: { limit: 20, hasNext: false, nextCursor: null },
};

describe('WarehouseController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const warehouseService = {
    calendar: jest.fn(),
    updateCalendar: jest.fn(),
    outstanding: jest.fn(),
    downtime: jest.fn(),
    schedule: jest.fn(),
    create: jest.fn(),
    list: jest.fn(),
    update: jest.fn(),
    setStatus: jest.fn(),
  };
  const authorization = { authorization: 'Bearer access-token' };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WarehouseController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: WarehouseService, useValue: warehouseService },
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
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(sellerOwner);
    warehouseService.list.mockResolvedValue(samplePage);
    warehouseService.create.mockResolvedValue(sampleWarehouse);
    warehouseService.update.mockResolvedValue(sampleWarehouse);
    warehouseService.setStatus.mockResolvedValue(sampleWarehouse);
  });

  describe('SS-1305 warehouse calendar', () => {
    const changes = {
      workingDays: [1, 2, 3, 4, 5],
      closedDates: ['2026-12-25'],
      expectedVersion: 1,
    };
    const manager = {
      ...orcaAdmin,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    };
    it('passes the selected instant and warehouse with the authenticated read scope', async () => {
      warehouseService.calendar.mockResolvedValue({
        warehouseId,
        intakeEligible: true,
      });
      const res = await fetch(
        `${baseUrl}/v1/warehouses/${warehouseId}/calendar?at=2026-10-20T03:00:00Z`,
        { headers: authorization },
      );
      expect(res.status).toBe(200);
      expect(warehouseService.calendar).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          action: 'warehouse.read',
          warehouseId,
        }),
        warehouseId,
        new Date('2026-10-20T03:00:00Z'),
      );
    });
    it('allows the assigned Manager to update calendar with the reviewed version', async () => {
      iam.authenticate.mockResolvedValue(manager);
      warehouseService.updateCalendar.mockResolvedValue({
        warehouseId,
        version: 2,
      });
      const res = await fetch(
        `${baseUrl}/v1/warehouses/${warehouseId}/calendar`,
        {
          method: 'PATCH',
          headers: { ...authorization, 'content-type': 'application/json' },
          body: JSON.stringify(changes),
        },
      );
      expect(res.status).toBe(200);
      expect(warehouseService.updateCalendar).toHaveBeenCalledWith(
        expect.objectContaining({
          platformUserId: manager.userId,
          action: 'warehouse.update',
          warehouseId,
        }),
        warehouseId,
        changes,
      );
    });
    it.each([
      { workingDays: [] },
      { workingDays: [0] },
      { workingDays: [8] },
      { workingDays: [1, 1] },
      { workingDays: null },
      { workingDays: [1.5] },
      { closedDates: ['2026-02-30'] },
      { closedDates: ['0000-01-01'] },
      { closedDates: ['2026-12-25', '2026-12-25'] },
      { closedDates: ['2026-12-25T00:00:00Z'] },
      { closedDates: null },
      { expectedVersion: 0 },
      { tenantId },
    ])(
      'rejects invalid calendar or injected fields before calling persistence',
      async (invalid) => {
        iam.authenticate.mockResolvedValue(manager);
        const res = await fetch(
          `${baseUrl}/v1/warehouses/${warehouseId}/calendar`,
          {
            method: 'PATCH',
            headers: { ...authorization, 'content-type': 'application/json' },
            body: JSON.stringify({ ...changes, ...invalid }),
          },
        );
        expect(res.status).toBe(400);
        expect(warehouseService.updateCalendar).not.toHaveBeenCalled();
      },
    );
    it.each([
      { ...sellerOwner, roles: ['SELLER_OWNER'] },
      { ...sellerOwner, roles: ['SELLER_STAFF'] },
      orcaAdmin,
      { ...orcaAdmin, roles: ['OPS_DISPATCHER'] },
      { ...orcaAdmin, roles: ['WAREHOUSE_STAFF'], warehouseIds: [warehouseId] },
      { ...manager, warehouseIds: [] },
    ])(
      'denies calendar mutation outside the assigned Manager role',
      async (actor) => {
        iam.authenticate.mockResolvedValue(actor);
        const res = await fetch(
          `${baseUrl}/v1/warehouses/${warehouseId}/calendar`,
          {
            method: 'PATCH',
            headers: { ...authorization, 'content-type': 'application/json' },
            body: JSON.stringify(changes),
          },
        );
        expect(res.status).toBe(403);
        expect(warehouseService.updateCalendar).not.toHaveBeenCalled();
      },
    );
    it('rejects an invalid instant and unauthorized fields on read', async () => {
      for (const query of ['at=invalid', `tenantId=${tenantId}`]) {
        const res = await fetch(
          `${baseUrl}/v1/warehouses/${warehouseId}/calendar?${query}`,
          { headers: authorization },
        );
        expect(res.status).toBe(400);
      }
      expect(warehouseService.calendar).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/warehouses', () => {
    it('allows SELLER_OWNER to list warehouses with 200', async () => {
      iam.authenticate.mockResolvedValue(sellerOwner);
      const res = await fetch(`${baseUrl}/v1/warehouses`, {
        headers: authorization,
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: [{ id: warehouseId, code: 'HN-HUB' }],
      });
      expect(warehouseService.list).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'warehouse.read', tenantId }),
        expect.anything(),
      );
    });

    it('allows SELLER_STAFF to list warehouses with 200', async () => {
      iam.authenticate.mockResolvedValue({
        ...sellerOwner,
        roles: ['SELLER_STAFF'],
      });
      const res = await fetch(`${baseUrl}/v1/warehouses`, {
        headers: authorization,
      });

      expect(res.status).toBe(200);
      expect(warehouseService.list).toHaveBeenCalled();
    });

    it.each([
      ['legacy TENANT_ADMIN', ['TENANT_ADMIN']],
      ['legacy DISPATCHER', ['DISPATCHER']],
      ['legacy ACCOUNTANT', ['ACCOUNTANT']],
      ['platform ORCA_ADMIN', ['ORCA_ADMIN']],
      ['mixed scope roles', ['SELLER_OWNER', 'ORCA_ADMIN']],
    ])('rejects %s on list with 403', async (_label, roles) => {
      iam.authenticate.mockResolvedValue({ ...sellerOwner, roles });
      const res = await fetch(`${baseUrl}/v1/warehouses`, {
        headers: authorization,
      });

      expect(res.status).toBe(403);
      expect(warehouseService.list).not.toHaveBeenCalled();
    });
  });

  describe('POST /v1/warehouses', () => {
    const validBody = {
      region: 'CENTRAL',
      code: 'NEW-HUB',
      name: 'New Logistics Hub',
      address: '456 Le Duan, Da Nang',
      provinceCode: '48',
      wardCode: '00002',
      latitude: 16.0544,
      longitude: 108.2022,
      dailyCapacity: 2000,
    };

    it('allows ORCA_ADMIN to create a warehouse with 201', async () => {
      iam.authenticate.mockResolvedValue(orcaAdmin);
      const res = await fetch(`${baseUrl}/v1/warehouses`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      });

      expect(res.status).toBe(201);
      expect(warehouseService.create).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'warehouse.create' }),
        expect.objectContaining({ code: 'NEW-HUB' }),
      );
    });

    it.each([
      ['SELLER_OWNER', sellerOwner],
      ['SELLER_STAFF', { ...sellerOwner, roles: ['SELLER_STAFF'] }],
      ['legacy TENANT_ADMIN', { ...sellerOwner, roles: ['TENANT_ADMIN'] }],
    ])('rejects %s on create with 403', async (_label, principal) => {
      iam.authenticate.mockResolvedValue(principal);
      const res = await fetch(`${baseUrl}/v1/warehouses`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      });

      expect(res.status).toBe(403);
      expect(warehouseService.create).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /v1/warehouses/:id', () => {
    it('allows assigned WAREHOUSE_MANAGER to update warehouse with 200', async () => {
      iam.authenticate.mockResolvedValue({
        ...orcaAdmin,
        roles: ['WAREHOUSE_MANAGER'],
        warehouseIds: [warehouseId],
      });
      const res = await fetch(`${baseUrl}/v1/warehouses/${warehouseId}`, {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Updated Hub Name', expectedVersion: 1 }),
      });

      expect(res.status).toBe(200);
      expect(warehouseService.update).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'warehouse.update', warehouseId }),
        warehouseId,
        expect.objectContaining({ name: 'Updated Hub Name' }),
      );
    });

    it('rejects SELLER_OWNER on update with 403', async () => {
      iam.authenticate.mockResolvedValue(sellerOwner);
      const res = await fetch(`${baseUrl}/v1/warehouses/${warehouseId}`, {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Updated Hub Name', expectedVersion: 1 }),
      });

      expect(res.status).toBe(403);
      expect(warehouseService.update).not.toHaveBeenCalled();
    });
  });

  describe('PATCH /v1/warehouses/:id/status', () => {
    it('allows ORCA_ADMIN to change warehouse status with 200', async () => {
      iam.authenticate.mockResolvedValue(orcaAdmin);
      const res = await fetch(
        `${baseUrl}/v1/warehouses/${warehouseId}/status`,
        {
          method: 'PATCH',
          headers: { ...authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'INACTIVE',
            expectedVersion: 1,
            reason: 'Maintenance',
          }),
        },
      );

      expect(res.status).toBe(200);
      expect(warehouseService.setStatus).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'warehouse_status.update',
          warehouseId,
        }),
        warehouseId,
        expect.objectContaining({ status: 'INACTIVE' }),
      );
    });

    it('rejects SELLER_OWNER on status change with 403', async () => {
      iam.authenticate.mockResolvedValue(sellerOwner);
      const res = await fetch(
        `${baseUrl}/v1/warehouses/${warehouseId}/status`,
        {
          method: 'PATCH',
          headers: { ...authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'INACTIVE',
            expectedVersion: 1,
            reason: 'Maintenance',
          }),
        },
      );

      expect(res.status).toBe(403);
      expect(warehouseService.setStatus).not.toHaveBeenCalled();
    });
  });

  it.each([
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ])('denies metadata edits by %s', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...orcaAdmin,
      roles: [role],
      warehouseIds: [warehouseId],
    });
    const res = await fetch(`${baseUrl}/v1/warehouses/${warehouseId}`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Forbidden', expectedVersion: 1 }),
    });
    expect(res.status).toBe(403);
    expect(warehouseService.update).not.toHaveBeenCalled();
  });
  it('requires live assigned Manager scope for downtime and rejects injected tenant', async () => {
    iam.authenticate.mockResolvedValue({
      ...orcaAdmin,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [warehouseId],
    });
    warehouseService.schedule.mockResolvedValue({
      id: warehouseId,
      warehouseId,
    });
    const dto = {
      startAt: '2026-10-10T00:00:00Z',
      endAt: '2026-10-11T00:00:00Z',
      reason: 'Maintenance',
      operationKey: warehouseId,
      expectedVersion: 1,
    };
    const request = (payload: unknown) =>
      fetch(`${baseUrl}/v1/warehouses/${warehouseId}/downtime`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    expect((await request(dto)).status).toBe(201);
    expect(warehouseService.schedule).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'warehouse_downtime.create',
        warehouseId,
      }),
      warehouseId,
      expect.objectContaining({ startAt: new Date(dto.startAt) }),
    );
    expect((await request({ ...dto, tenantId })).status).toBe(400);
    iam.authenticate.mockResolvedValue({
      ...orcaAdmin,
      roles: ['WAREHOUSE_MANAGER'],
      warehouseIds: [],
    });
    expect((await request(dto)).status).toBe(403);
    iam.authenticate.mockResolvedValue(orcaAdmin);
    expect((await request(dto)).status).toBe(403);
  });
  it('publishes OpenAPI document for warehouses', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const list = document.paths['/api/v1/warehouses']?.get;
    const create = document.paths['/api/v1/warehouses']?.post;
    const update = document.paths['/api/v1/warehouses/{warehouseId}']?.patch;
    const status =
      document.paths['/api/v1/warehouses/{warehouseId}/status']?.patch;

    expect(list?.responses['200']).toBeDefined();
    expect(list?.responses['403']).toBeDefined();
    expect(create?.responses['201']).toBeDefined();
    expect(create?.responses['403']).toBeDefined();
    expect(update?.responses['200']).toBeDefined();
    expect(update?.responses['403']).toBeDefined();
    expect(status?.responses['200']).toBeDefined();
    expect(status?.responses['403']).toBeDefined();
  });
});
