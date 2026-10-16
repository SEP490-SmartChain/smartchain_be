import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  StaffAccountService,
  type AuthPrincipal,
  type StaffAccount,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { StaffAccountsController } from './staff-accounts.controller';

const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: '0901234567',
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const staff: StaffAccount = {
  userId: '00000000-0000-4000-8000-000000000004',
  fullName: 'Test Staff',
  email: 'staff@example.test',
  phone: '0987654321',
  avatarUrl: 'https://cdn.example.test/staff.webp',
  roles: ['SELLER_STAFF'],
  lastSessionAt: new Date('2026-09-10T02:00:00.000Z'),
  status: 'ACTIVE',
};

describe('StaffAccountsController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const staffAccounts = {
    list: jest.fn(),
    changeStatus: jest.fn(),
    updateProfile: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [StaffAccountsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: StaffAccountService, useValue: staffAccounts },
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
    iam.authenticate.mockResolvedValue(admin);
    staffAccounts.list.mockResolvedValue({
      items: [staff],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    staffAccounts.changeStatus.mockResolvedValue({
      ...staff,
      status: 'LOCKED',
    });
    staffAccounts.updateProfile.mockResolvedValue({
      ...staff,
      fullName: 'Updated Staff Name',
    });
  });

  const authorization = { authorization: 'Bearer access-token' };

  it('returns a tenant-scoped paginated directory', async () => {
    const response = await fetch(
      `${baseUrl}/v1/iam/users?limit=20&search=staff&role=SELLER_STAFF&status=ACTIVE`,
      { headers: authorization },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: [
        {
          userId: staff.userId,
          phone: staff.phone,
          avatarUrl: staff.avatarUrl,
          status: 'ACTIVE',
        },
      ],
      meta: {
        pagination: { limit: 20, hasNext: false, nextCursor: null },
      },
    });
    expect(staffAccounts.list).toHaveBeenCalledWith(
      expect.objectContaining({ userId: admin.userId }),
      expect.objectContaining({
        limit: 20,
        search: 'staff',
        role: 'SELLER_STAFF',
        status: 'ACTIVE',
      }),
    );
  });

  it('locks a staff account and returns the standard success envelope', async () => {
    const response = await fetch(
      `${baseUrl}/v1/iam/users/${staff.userId}/status`,
      {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'LOCKED' }),
      },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { userId: staff.userId, status: 'LOCKED' },
    });
    expect(staffAccounts.changeStatus).toHaveBeenCalledWith(
      expect.objectContaining({ userId: admin.userId }),
      staff.userId,
      'LOCKED',
    );
  });

  it('rejects invalid status input before calling the service', async () => {
    const response = await fetch(
      `${baseUrl}/v1/iam/users/${staff.userId}/status`,
      {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'SUSPENDED' }),
      },
    );

    expect(response.status).toBe(400);
    expect(staffAccounts.changeStatus).not.toHaveBeenCalled();
  });

  it('maps the self-lock business rule to HTTP 422', async () => {
    staffAccounts.changeStatus.mockRejectedValue(
      new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'IAM.SELF_LOCK_FORBIDDEN',
        message: 'You cannot lock your own administrative account.',
      }),
    );
    const response = await fetch(
      `${baseUrl}/v1/iam/users/${admin.userId}/status`,
      {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'LOCKED' }),
      },
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: 'IAM.SELF_LOCK_FORBIDDEN', statusCode: 422 },
    });
  });

  it.each([
    ['SELLER_STAFF', ['SELLER_STAFF']],
    ['legacy TENANT_ADMIN', ['TENANT_ADMIN']],
    ['legacy DISPATCHER', ['DISPATCHER']],
    ['legacy ACCOUNTANT', ['ACCOUNTANT']],
    ['platform ORCA_ADMIN', ['ORCA_ADMIN']],
    ['mixed scope roles', ['SELLER_OWNER', 'ORCA_ADMIN']],
  ])(
    'rejects authenticated users with %s from listing staff accounts',
    async (_label, roles) => {
      iam.authenticate.mockResolvedValue({ ...admin, roles });

      const response = await fetch(`${baseUrl}/v1/iam/users`, {
        headers: authorization,
      });

      expect(response.status).toBe(403);
      expect(staffAccounts.list).not.toHaveBeenCalled();
    },
  );

  it('updates staff profile and returns the standard success envelope', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/${staff.userId}`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Updated Staff Name' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { userId: staff.userId, fullName: 'Updated Staff Name' },
    });
    expect(staffAccounts.updateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ userId: admin.userId }),
      staff.userId,
      { fullName: 'Updated Staff Name' },
    );
  });

  it('updates staff profile with phone and avatarUrl', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/${staff.userId}`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Updated Staff Name',
        phone: '0901234567',
        avatarUrl: 'https://cdn.example.test/avatars/staff.webp',
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { userId: staff.userId, fullName: 'Updated Staff Name' },
    });
    expect(staffAccounts.updateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ userId: admin.userId }),
      staff.userId,
      {
        fullName: 'Updated Staff Name',
        phone: '0901234567',
        avatarUrl: 'https://cdn.example.test/avatars/staff.webp',
      },
    );
  });

  it('allows self-update of profile with "me"', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/me`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Updated Staff Name' }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { userId: staff.userId, fullName: 'Updated Staff Name' },
    });
    expect(staffAccounts.updateProfile).toHaveBeenCalledWith(
      expect.objectContaining({ userId: admin.userId }),
      'me',
      { fullName: 'Updated Staff Name' },
    );
  });

  it('allows a platform manager to update their own avatar', async () => {
    const actor = {
      ...admin,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['WAREHOUSE_MANAGER'],
    };
    iam.authenticate.mockResolvedValue(actor);
    const avatarUrl = `platform/users/${admin.userId}/avatars/avatar.webp`;
    staffAccounts.updateProfile.mockResolvedValue({
      ...staff,
      userId: admin.userId,
      avatarUrl,
      roles: actor.roles,
    });
    const response = await fetch(`${baseUrl}/v1/iam/users/me`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatarUrl }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { userId: admin.userId, avatarUrl },
    });
    expect(staffAccounts.updateProfile).toHaveBeenCalledWith(actor, 'me', {
      avatarUrl,
    });
  });

  it('rejects invalid fullName input (< 2 chars) before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/${staff.userId}`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'A' }),
    });

    expect(response.status).toBe(400);
    expect(staffAccounts.updateProfile).not.toHaveBeenCalled();
  });

  it('rejects null fullName before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/me`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: null }),
    });

    expect(response.status).toBe(400);
    expect(staffAccounts.updateProfile).not.toHaveBeenCalled();
  });

  it('rejects fullName longer than 100 characters', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/me`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'A'.repeat(101) }),
    });

    expect(response.status).toBe(400);
    expect(staffAccounts.updateProfile).not.toHaveBeenCalled();
  });

  it('rejects non-canonical phone and an empty avatar reference', async () => {
    for (const body of [{ phone: '+84901234567' }, { avatarUrl: '   ' }]) {
      const response = await fetch(`${baseUrl}/v1/iam/users/me`, {
        method: 'PATCH',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      expect(response.status).toBe(400);
    }
    expect(staffAccounts.updateProfile).not.toHaveBeenCalled();
  });

  it('rejects invalid userId format that is not uuid or "me"', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/users/not-a-valid-uuid`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Valid Name' }),
    });

    expect(response.status).toBe(400);
    expect(staffAccounts.updateProfile).not.toHaveBeenCalled();
  });

  it('publishes list, lock, and update contracts in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('orca').build(),
    );
    const list = document.paths['/api/v1/iam/users']?.get;
    const change = document.paths['/api/v1/iam/users/{userId}/status']?.patch;
    const update = document.paths['/api/v1/iam/users/{userId}']?.patch;

    expect(list?.responses['200']).toBeDefined();
    expect(change?.responses['200']).toBeDefined();
    expect(change?.responses['403']).toBeDefined();
    expect(change?.responses['404']).toBeDefined();
    expect(change?.responses['422']).toBeDefined();

    expect(update?.responses['200']).toBeDefined();
    expect(update?.responses['400']).toBeDefined();
    expect(update?.responses['403']).toBeDefined();
    expect(update?.responses['404']).toBeDefined();
  });
});
