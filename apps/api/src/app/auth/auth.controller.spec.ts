import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import {
  Controller,
  Get,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  RequireRoles,
  type AuthPrincipal,
  type SessionResult,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { TransformInterceptor } from '../common/http/transform.interceptor';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { AuthController } from './auth.controller';

@Controller('platform-test')
class PlatformController {
  @Get() @RequireRoles('ORCA_ADMIN') read(): string {
    return 'platform';
  }

  @Get('undecided') undecided(): string {
    return 'undecided';
  }
}
const user: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: 'test-session',
  actorScope: 'TENANT',
  email: 'staff@example.test',
  fullName: 'Staff',
  phone: '0901234567',
  avatarUrl: 'https://cdn.example.test/avatar.webp',
  roles: ['SELLER_STAFF'],
  permissions: [],
};

describe('AuthController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const iam = {
    login: jest.fn(),
    refresh: jest.fn(),
    authenticate: jest.fn(),
    logout: jest.fn(),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AuthController, PlatformController],
      providers: [
        { provide: IamService, useValue: iam },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            NODE_ENV: 'production',
            AUTH_WEB_ORIGIN: 'https://app.example.test',
          }),
        },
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
    const result: SessionResult = {
      user,
      accessToken: 'access-token',
      refreshToken: 'secret-refresh-token',
      expiresIn: 900,
      expiresAt: new Date('2030-01-01'),
      rememberSession: true,
    };
    iam.login.mockResolvedValue(result);
    iam.refresh.mockResolvedValue(result);
    iam.authenticate.mockResolvedValue(user);
  });
  const post = (
    route: string,
    body: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${baseUrl}/v1/auth/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  it('returns a success envelope and secure HttpOnly cookie without exposing the refresh token', async () => {
    const response = await post('login', {
      email: ' STAFF@EXAMPLE.TEST ',
      password: 'TestOnly!42',
      rememberSession: true,
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        accessToken: 'access-token',
        expiresIn: 900,
        user: { email: user.email, actorScope: 'TENANT' },
      },
      meta: { path: '/api/v1/auth/login', requestId: expect.any(String) },
    });
    expect(JSON.stringify(body)).not.toContain('secret-refresh-token');
    expect(response.headers.get('set-cookie')).toMatch(
      /HttpOnly; Secure; SameSite=Strict/,
    );
    expect(response.headers.get('set-cookie')).toContain('Path=/api/v1/auth');
    expect(iam.login).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'staff@example.test' }),
    );
  });
  it('returns only allowlisted user fields when the session user carries a password hash', async () => {
    iam.login.mockResolvedValue({
      user: {
        ...user,
        serviceStatus: 'PENDING_ACTIVATION',
        passwordHash: '$argon2id$v=19$leak',
      },
      accessToken: 'access-token',
      refreshToken: 'secret-refresh-token',
      expiresIn: 900,
      expiresAt: new Date('2030-01-01'),
      rememberSession: true,
    });

    const response = await post('login', {
      email: 'staff@example.test',
      password: 'TestOnly!42',
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      data: {
        user: {
          userId: user.userId,
          email: user.email,
          serviceStatus: 'PENDING_ACTIVATION',
        },
      },
    });
    expect(body).not.toHaveProperty('data.user.passwordHash');
    expect(body).not.toHaveProperty('data.user.sessionId');
    expect(JSON.stringify(body)).not.toContain('argon2id');
  });
  it('returns 400 and does not call login when input is malformed or tries to supply a tenant', async () => {
    const response = await post('login', {
      email: 'bad',
      password: 'short',
      tenantId: user.tenantId,
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'VALIDATION.INVALID_REQUEST', statusCode: 400 },
    });
    expect(iam.login).not.toHaveBeenCalled();
  });
  it('returns a generic 401 error envelope on invalid credentials', async () => {
    iam.login.mockRejectedValue(
      new ApplicationError({
        category: 'AUTHENTICATION',
        code: 'AUTH.INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
      }),
    );
    const response = await post('login', {
      email: user.email,
      password: 'incorrect!',
    });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'AUTH.INVALID_CREDENTIALS', statusCode: 401 },
    });
  });
  it('rejects a cross-origin refresh before any service call', async () => {
    const response = await post(
      'refresh',
      {},
      { origin: 'https://evil.example', cookie: 'orca_refresh=secret' },
    );

    expect(response.status).toBe(403);
    expect(iam.refresh).not.toHaveBeenCalled();
  });
  it('reads refresh credentials from the cookie and returns the rotated session', async () => {
    const response = await post(
      'refresh',
      {},
      { cookie: 'other=value; orca_refresh=old-token' },
    );
    const body = (await response.json()) as {
      data: { user: { actorScope: string } };
    };

    expect(response.status).toBe(200);
    expect(body.data.user.actorScope).toBe('TENANT');
    expect(iam.refresh).toHaveBeenCalledWith('old-token');
  });
  it('clears the cookie and returns data null when logging out', async () => {
    const response = await post(
      'logout',
      {},
      { cookie: 'orca_refresh=old-token' },
    );

    expect(iam.logout).toHaveBeenCalledWith('old-token', undefined);
    expect(response.headers.get('set-cookie')).toContain(
      'Expires=Thu, 01 Jan 1970',
    );
    expect(await response.json()).toMatchObject({ success: true, data: null });
  });
  it('returns 401 for anonymous requests and 403 for the wrong role', async () => {
    const anonymous = await fetch(`${baseUrl}/v1/auth/me`);
    const forbidden = await fetch(`${baseUrl}/platform-test`, {
      headers: { authorization: 'Bearer access-token' },
    });

    expect(anonymous.status).toBe(401);
    expect(forbidden.status).toBe(403);
  });
  it('denies an authenticated principal on a route with no authorization metadata', async () => {
    const response = await fetch(`${baseUrl}/platform-test/undecided`, {
      headers: { authorization: 'Bearer access-token' },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
    });
  });
  it('returns the safe current profile without exposing the session id', async () => {
    const response = await fetch(`${baseUrl}/v1/auth/me`, {
      headers: { authorization: 'Bearer access-token' },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      data: {
        userId: user.userId,
        actorScope: 'TENANT',
        phone: user.phone,
        avatarUrl: user.avatarUrl,
      },
    });
    expect(JSON.stringify(body)).not.toContain('sessionId');
  });
});
