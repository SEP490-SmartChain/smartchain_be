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
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';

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
        tenantId,
        expect.anything(),
        expect.objectContaining({ action: 'warehouse.read' }),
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
        null,
        expect.objectContaining({ code: 'NEW-HUB' }),
        expect.objectContaining({ action: 'warehouse.create' }),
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
    it('allows ORCA_ADMIN to update warehouse with 200', async () => {
      iam.authenticate.mockResolvedValue(orcaAdmin);
      const res = await fetch(`${baseUrl}/v1/warehouses/${warehouseId}`, {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Updated Hub Name' }),
      });

      expect(res.status).toBe(200);
      expect(warehouseService.update).toHaveBeenCalledWith(
        null,
        warehouseId,
        expect.objectContaining({ name: 'Updated Hub Name' }),
        expect.objectContaining({ action: 'warehouse.update' }),
      );
    });

    it('rejects SELLER_OWNER on update with 403', async () => {
      iam.authenticate.mockResolvedValue(sellerOwner);
      const res = await fetch(`${baseUrl}/v1/warehouses/${warehouseId}`, {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Updated Hub Name' }),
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
          body: JSON.stringify({ status: 'INACTIVE' }),
        },
      );

      expect(res.status).toBe(200);
      expect(warehouseService.setStatus).toHaveBeenCalledWith(
        null,
        warehouseId,
        expect.objectContaining({ status: 'INACTIVE' }),
        expect.objectContaining({ action: 'warehouse.update' }),
      );
    });

    it('rejects SELLER_OWNER on status change with 403', async () => {
      iam.authenticate.mockResolvedValue(sellerOwner);
      const res = await fetch(
        `${baseUrl}/v1/warehouses/${warehouseId}/status`,
        {
          method: 'PATCH',
          headers: { ...authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'INACTIVE' }),
        },
      );

      expect(res.status).toBe(403);
      expect(warehouseService.setStatus).not.toHaveBeenCalled();
    });
  });

  it('publishes OpenAPI document for warehouses', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const list = document.paths['/api/v1/warehouses']?.get;
    const create = document.paths['/api/v1/warehouses']?.post;
    const update = document.paths['/api/v1/warehouses/{id}']?.patch;
    const status = document.paths['/api/v1/warehouses/{id}/status']?.patch;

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
