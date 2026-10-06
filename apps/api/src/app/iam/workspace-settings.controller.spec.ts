import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  WorkspaceSettingsService,
  type AuthPrincipal,
} from '@smartchain/iam';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { WorkspaceSettingsController } from './workspace-settings.controller';

const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const settings = {
  tenantId: admin.tenantId,
  name: 'ABC Logistics',
  logoKey: null,
  updatedAt: new Date('2026-09-22T00:00:00.000Z'),
};

describe('WorkspaceSettingsController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const workspace = { get: jest.fn(), update: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [WorkspaceSettingsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: WorkspaceSettingsService, useValue: workspace },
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

  afterAll(async () => app.close());

  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(admin);
    workspace.get.mockResolvedValue(settings);
    workspace.update.mockResolvedValue({
      ...settings,
      name: 'Updated Workspace',
    });
  });

  const authorization = { authorization: 'Bearer access-token' };

  it('returns the current tenant workspace settings', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/workspace`, {
      headers: authorization,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { tenantId: admin.tenantId, name: settings.name, logoKey: null },
    });
    expect(workspace.get).toHaveBeenCalledWith(admin);
  });

  it('validates and trims a workspace update before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/workspace`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '  Updated Workspace  ', logoKey: null }),
    });

    expect(response.status).toBe(200);
    expect(workspace.update).toHaveBeenCalledWith(admin, {
      name: 'Updated Workspace',
      logoKey: null,
    });
  });

  it('rejects an invalid workspace name before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/iam/workspace`, {
      method: 'PATCH',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'x' }),
    });

    expect(response.status).toBe(400);
    expect(workspace.update).not.toHaveBeenCalled();
  });

  it.each([
    ['SELLER_STAFF', ['SELLER_STAFF']],
    ['legacy TENANT_ADMIN', ['TENANT_ADMIN']],
    ['legacy DISPATCHER', ['DISPATCHER']],
    ['legacy ACCOUNTANT', ['ACCOUNTANT']],
    ['platform ORCA_ADMIN', ['ORCA_ADMIN']],
    ['mixed scope roles', ['SELLER_OWNER', 'ORCA_ADMIN']],
  ])(
    'rejects authenticated users with %s from accessing workspace settings',
    async (_label, roles) => {
      iam.authenticate.mockResolvedValue({ ...admin, roles });

      const response = await fetch(`${baseUrl}/v1/iam/workspace`, {
        headers: authorization,
      });

      expect(response.status).toBe(403);
      expect(workspace.get).not.toHaveBeenCalled();
    },
  );

  it('publishes read and update contracts in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('SmartChain').build(),
    );
    const path = document.paths['/api/v1/iam/workspace'];

    expect(path?.get?.responses['200']).toBeDefined();
    expect(path?.get?.responses['403']).toBeDefined();
    expect(path?.patch?.responses['200']).toBeDefined();
    expect(path?.patch?.responses['400']).toBeDefined();
  });
});
