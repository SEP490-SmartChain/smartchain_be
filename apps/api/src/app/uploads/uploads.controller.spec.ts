import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type AuthRole,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';
import { UploadService } from '@orca/uploads';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { UploadsController } from './uploads.controller';

const user: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'dispatcher@example.test',
  fullName: 'Test Dispatcher',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_STAFF'],
  permissions: [],
};

describe('UploadsController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const uploads = {
    createUploadUrl: jest.fn(),
    createWorkspaceLogoDownloadUrl: jest.fn(),
    createAvatarDownloadUrl: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UploadsController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: UploadService, useValue: uploads },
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
    iam.authenticate.mockResolvedValue(user);
    uploads.createUploadUrl.mockResolvedValue({
      method: 'PUT',
      uploadUrl: 'http://localhost:9000/bucket/signed',
      objectKey:
        'tenants/00000000-0000-4000-8000-000000000002/users/00000000-0000-4000-8000-000000000001/avatars/file.webp',
      expiresInSeconds: 900,
      headers: { 'Content-Type': 'image/webp' },
    });
    uploads.createWorkspaceLogoDownloadUrl.mockResolvedValue({
      downloadUrl: 'http://localhost:9000/bucket/logo?signature=test',
      expiresInSeconds: 900,
    });
    uploads.createAvatarDownloadUrl.mockResolvedValue({
      downloadUrl: 'http://localhost:9000/bucket/avatar.webp?signature=test',
      expiresInSeconds: 900,
    });
  });

  const requestBody = {
    purpose: 'AVATAR',
    fileName: 'avatar.webp',
    contentType: 'image/webp',
    fileSizeBytes: 1024,
  };
  const authorization = { authorization: 'Bearer access-token' };
  const authenticateAs = (roles: readonly AuthRole[]): void => {
    iam.authenticate.mockResolvedValue({ ...user, roles });
  };

  it('allows any authenticated tenant user to request an avatar upload URL', async () => {
    const response = await fetch(`${baseUrl}/v1/uploads/presign`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        method: 'PUT',
        expiresInSeconds: 900,
        headers: { 'Content-Type': 'image/webp' },
      },
    });
    expect(uploads.createUploadUrl).toHaveBeenCalledWith({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      ...requestBody,
    });
  });

  it('rejects a request that carries no access token', async () => {
    const response = await fetch(`${baseUrl}/v1/uploads/presign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
    });
    expect(uploads.createUploadUrl).not.toHaveBeenCalled();
  });

  it('authorizes workspace-logo uploads for SELLER_OWNER only', async () => {
    authenticateAs(['SELLER_OWNER']);

    const allowed = await fetch(`${baseUrl}/v1/uploads/presign`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...requestBody, purpose: 'WORKSPACE_LOGO' }),
    });

    expect(allowed.status).toBe(200);
    expect(uploads.createUploadUrl).toHaveBeenCalledTimes(1);

    for (const roles of [
      ['SELLER_STAFF'],
      ['TENANT_ADMIN'],
      ['DISPATCHER'],
      ['ACCOUNTANT'],
    ] as const) {
      jest.resetAllMocks();
      authenticateAs(roles);

      const denied = await fetch(`${baseUrl}/v1/uploads/presign`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...requestBody, purpose: 'WORKSPACE_LOGO' }),
      });

      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        success: false,
        error: { code: 'UPLOAD.PURPOSE_FORBIDDEN', statusCode: 403 },
      });
    }
  });

  it('keeps reconciliation uploads closed for every tenant role until an action is approved', async () => {
    for (const roles of [
      ['SELLER_OWNER'],
      ['SELLER_STAFF'],
      ['TENANT_ADMIN'],
      ['DISPATCHER'],
      ['ACCOUNTANT'],
    ] as const) {
      jest.resetAllMocks();
      authenticateAs(roles);

      const denied = await fetch(`${baseUrl}/v1/uploads/presign`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...requestBody, purpose: 'RECONCILIATION' }),
      });

      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        success: false,
        error: { code: 'UPLOAD.PURPOSE_FORBIDDEN', statusCode: 403 },
      });
      expect(uploads.createUploadUrl).not.toHaveBeenCalled();
    }
  });

  it('denies a platform principal the tenant upload purposes', async () => {
    iam.authenticate.mockResolvedValue({
      ...user,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['ORCA_ADMIN'],
    });

    const response = await fetch(`${baseUrl}/v1/uploads/presign`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...requestBody, purpose: 'RECONCILIATION' }),
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'UPLOAD.PURPOSE_FORBIDDEN', statusCode: 403 },
    });
    expect(uploads.createUploadUrl).not.toHaveBeenCalled();
  });

  it('rejects unsupported content types before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/uploads/presign`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...requestBody, contentType: 'application/pdf' }),
    });

    expect(response.status).toBe(400);
    expect(uploads.createUploadUrl).not.toHaveBeenCalled();
  });

  it('returns a signed read URL for a tenant avatar object', async () => {
    const objectKey =
      'tenants/00000000-0000-4000-8000-000000000002/users/00000000-0000-4000-8000-000000000001/avatars/file.webp';
    const response = await fetch(`${baseUrl}/v1/uploads/avatar-url`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ objectKey }),
    });

    expect(response.status).toBe(200);
    expect(uploads.createAvatarDownloadUrl).toHaveBeenCalledWith({
      tenantId: user.tenantId,
      actorUserId: user.userId,
      objectKey,
    });
  });

  it('passes the authenticated platform identity to avatar signing without a seller', async () => {
    iam.authenticate.mockResolvedValue({
      ...user,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['WAREHOUSE_MANAGER'],
    });
    const objectKey = `platform/users/${user.userId}/avatars/avatar.webp`;
    for (const [path, body] of [
      ['presign', requestBody],
      ['avatar-url', { objectKey }],
    ] as const) {
      const response = await fetch(`${baseUrl}/v1/uploads/${path}`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
    }
    expect(uploads.createUploadUrl).toHaveBeenCalledWith({
      ...requestBody,
      tenantId: null,
      actorUserId: user.userId,
    });
    expect(uploads.createAvatarDownloadUrl).toHaveBeenCalledWith({
      tenantId: null,
      actorUserId: user.userId,
      objectKey,
    });
  });

  it('rejects an empty avatar object key before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/uploads/avatar-url`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ objectKey: '' }),
    });

    expect(response.status).toBe(400);
    expect(uploads.createAvatarDownloadUrl).not.toHaveBeenCalled();
  });

  it('publishes the avatar read URL responses in OpenAPI', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('orca').build(),
    );
    const operation = document.paths['/api/v1/uploads/avatar-url']?.post;

    expect(operation?.responses['200']).toBeDefined();
    expect(operation?.responses['400']).toBeDefined();
    expect(operation?.responses['403']).toBeDefined();
    expect(operation?.responses['503']).toBeDefined();
  });

  it('returns 429 and Retry-After when the account quota is exhausted', async () => {
    uploads.createUploadUrl.mockRejectedValue(
      new ApplicationError({
        category: 'RATE_LIMIT',
        code: 'UPLOAD.PRESIGN_RATE_LIMITED',
        message: 'Too many upload URL requests.',
        details: { retryAfter: 42 },
      }),
    );

    const response = await fetch(`${baseUrl}/v1/uploads/presign`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
    });

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('42');
    expect(await response.json()).toMatchObject({
      success: false,
      error: {
        code: 'UPLOAD.PRESIGN_RATE_LIMITED',
        statusCode: 429,
        details: { retryAfter: 42 },
      },
    });
  });

  it('signs a workspace logo read for SELLER_OWNER and rejects other roles', async () => {
    authenticateAs(['SELLER_OWNER']);
    const objectKey = `tenants/${user.tenantId}/workspace/logo/logo.webp`;

    const response = await fetch(`${baseUrl}/v1/uploads/workspace-logo-url`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ objectKey }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { expiresInSeconds: 900 },
    });
    expect(uploads.createWorkspaceLogoDownloadUrl).toHaveBeenCalledWith({
      tenantId: user.tenantId,
      objectKey,
    });

    for (const roles of [
      ['SELLER_STAFF'],
      ['TENANT_ADMIN'],
      ['DISPATCHER'],
      ['ACCOUNTANT'],
    ] as const) {
      jest.resetAllMocks();
      authenticateAs(roles);

      const denied = await fetch(`${baseUrl}/v1/uploads/workspace-logo-url`, {
        method: 'POST',
        headers: { ...authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ objectKey }),
      });

      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        success: false,
        error: { code: 'UPLOAD.PURPOSE_FORBIDDEN', statusCode: 403 },
      });
      expect(uploads.createWorkspaceLogoDownloadUrl).not.toHaveBeenCalled();
    }
  });

  it('rejects an empty workspace logo object key before calling the service', async () => {
    const response = await fetch(`${baseUrl}/v1/uploads/workspace-logo-url`, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify({ objectKey: '' }),
    });

    expect(response.status).toBe(400);
    expect(uploads.createWorkspaceLogoDownloadUrl).not.toHaveBeenCalled();
  });
});
