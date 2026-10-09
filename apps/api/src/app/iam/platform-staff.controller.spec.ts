import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthGuard,
  IamService,
  PlatformStaffService,
  type AuthPrincipal,
} from '@smartchain/iam';
import { ApplicationError } from '@smartchain/shared';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformStaffController } from './platform-staff.controller';

const id = '00000000-0000-4000-8000-000000000001';
const actor: AuthPrincipal = {
  userId: id,
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  permissions: [],
  email: 'admin@example.test',
  fullName: 'Admin',
  phone: null,
  avatarUrl: null,
  sessionId: 'session',
};
describe('PlatformStaffController HTTP contract', () => {
  let app: INestApplication;
  let url: string;
  const iam = { authenticate: jest.fn() };
  const staff = {
    list: jest.fn(),
    warehouseOptions: jest.fn(),
    replace: jest.fn(),
  };
  const headers = {
    authorization: 'Bearer fixture-token',
    'content-type': 'application/json',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PlatformStaffController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: PlatformStaffService, useValue: staff },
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
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/admin/staff`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor);
    staff.replace.mockResolvedValue({
      userId: id,
      email: 'staff@example.test',
      fullName: 'Staff',
      warehouseIds: [],
    });
  });
  it('returns replacement in the standard success envelope', async () => {
    const response = await fetch(`${url}/${id}/warehouses`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ warehouseIds: [] }),
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: { userId: id, warehouseIds: [] },
    });
    expect(staff.replace).toHaveBeenCalledWith(actor, id, { warehouseIds: [] });
  });
  it.each([
    { warehouseIds: [id, id] },
    {
      warehouseIds: [
        '00000000-0000-4000-8000-00000000000a',
        '00000000-0000-4000-8000-00000000000A',
      ],
    },
    { warehouseIds: ['invalid'] },
    { warehouseIds: [], actorScope: 'PLATFORM' },
    {},
  ])(
    'rejects invalid or injected input with 400 and no write',
    async (body) => {
      const response = await fetch(`${url}/${id}/warehouses`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST' },
      });
      expect(staff.replace).not.toHaveBeenCalled();
    },
  );
  it('requires authentication with 401', async () => {
    const response = await fetch(url);
    expect(response.status).toBe(401);
    expect(staff.list).not.toHaveBeenCalled();
  });
  it('returns staff to an authorized Admin through the read action guard', async () => {
    staff.list.mockResolvedValue({
      items: [
        {
          userId: id,
          fullName: 'Staff',
          email: 'staff@example.test',
          warehouseIds: [],
        },
      ],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });

    const response = await fetch(url, { headers });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      data: [{ userId: id, warehouseIds: [] }],
      meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
    });
    expect(staff.list).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ limit: 20 }),
    );
  });
  it('rejects Manager list access even though the role has a staff read action', async () => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: ['WAREHOUSE_MANAGER'],
    });

    const response = await fetch(url, { headers });

    expect(response.status).toBe(403);
    expect(staff.list).not.toHaveBeenCalled();
  });
  it.each([
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
  ])('rejects %s with 403', async (role) => {
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
    });
    const response = await fetch(`${url}/${id}/warehouses`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ warehouseIds: [] }),
    });
    expect(response.status).toBe(403);
    expect(staff.replace).not.toHaveBeenCalled();
  });
  it('returns the stable missing staff error with 404', async () => {
    staff.replace.mockRejectedValue(
      new ApplicationError({
        category: 'NOT_FOUND',
        code: 'IAM.PLATFORM_STAFF_NOT_FOUND',
        message: 'Staff not found.',
      }),
    );
    const response = await fetch(`${url}/${id}/warehouses`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ warehouseIds: [] }),
    });
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: { code: 'IAM.PLATFORM_STAFF_NOT_FOUND' },
    });
  });
});
