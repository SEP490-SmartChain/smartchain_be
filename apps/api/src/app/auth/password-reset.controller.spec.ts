import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  PasswordResetConfirmService,
  PasswordResetRequestService,
  passwordResetInvalidToken,
  passwordResetRateLimited,
  passwordResetUnavailable,
  type ResetRequestResult,
} from '@smartchain/iam';

import { TransformInterceptor } from '../common/http/transform.interceptor';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PasswordResetController } from './password-reset.controller';

const mockIam = {
  authenticate: jest.fn(),
};

const mockPasswordResetService = {
  requestPasswordReset: jest.fn(),
};

const mockPasswordResetConfirmService = {
  confirm: jest.fn(),
};

const successResponse: ResetRequestResult = {
  messageKey: 'auth.passwordResetRequested',
};

describe('PasswordResetController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PasswordResetController],
      providers: [
        { provide: IamService, useValue: mockIam },
        {
          provide: PasswordResetRequestService,
          useValue: mockPasswordResetService,
        },
        {
          provide: PasswordResetConfirmService,
          useValue: mockPasswordResetConfirmService,
        },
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
    mockPasswordResetService.requestPasswordReset.mockResolvedValue(
      successResponse,
    );
  });

  const post = (
    body: unknown,
    headers: Record<string, string> = {},
    contentType = 'application/json',
  ) =>
    fetch(`${baseUrl}/v1/auth/password-reset-requests`, {
      method: 'POST',
      headers: {
        ...(contentType ? { 'Content-Type': contentType } : {}),
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  const validBody = {
    email: 'User@Example.Test',
  };

  it('is public, returns 200 with envelope and sets Cache-Control: no-store', async () => {
    const response = await post(validBody);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(body).toMatchObject({
      success: true,
      data: {
        messageKey: 'auth.passwordResetRequested',
      },
    });
    expect(mockPasswordResetService.requestPasswordReset).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'user@example.test' }),
      expect.objectContaining({
        requestId: expect.any(String),
        peerIp: expect.any(String),
      }),
    );
  });

  it('propagates custom valid x-request-id and sanitizes invalid/long IDs', async () => {
    const validCustomId = 'custom-correlation-id-999';
    const response = await post(validBody, { 'x-request-id': validCustomId });

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBe(validCustomId);
    expect(mockPasswordResetService.requestPasswordReset).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ requestId: validCustomId }),
    );

    // Over-length ID should trigger generation of a safe UUID
    const tooLongId = 'a'.repeat(129);
    const longResponse = await post(validBody, { 'x-request-id': tooLongId });
    const generatedId = longResponse.headers.get('x-request-id');
    expect(generatedId).not.toBe(tooLongId);
    expect(generatedId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    // Test controller directly for CRLF sanitization
    const controller = app.get(PasswordResetController);
    const mockRes = {
      setHeader: jest.fn(),
    } as unknown as import('express').Response;
    const mockReq = {
      headers: {
        'x-request-id': 'bad-id\r\nX-Injected: true',
        origin: 'https://app.example.test',
      },
      is: () => true,
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as import('express').Request;

    await controller.requestPasswordReset(validBody, mockReq, mockRes);
    expect(mockRes.setHeader).toHaveBeenCalledWith(
      'x-request-id',
      expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      ),
    );
  });

  it('returns 400 when email is missing or malformed', async () => {
    const response = await post({ email: 'not-an-email' });
    expect(response.status).toBe(400);

    const body = await response.json();
    expect(body).toMatchObject({
      success: false,
      error: { code: 'VALIDATION.INVALID_REQUEST' },
    });
    expect(
      mockPasswordResetService.requestPasswordReset,
    ).not.toHaveBeenCalled();
  });

  it('returns 400 when extra unexpected fields are present', async () => {
    const response = await post({
      email: 'user@example.com',
      tenantId: 'some-tenant',
    });
    expect(response.status).toBe(400);
    expect(
      mockPasswordResetService.requestPasswordReset,
    ).not.toHaveBeenCalled();
  });

  it('returns 403 when origin does not match allowed web origin', async () => {
    const response = await post(validBody, {
      origin: 'https://evil.hacker.com',
    });
    expect(response.status).toBe(403);
    expect(
      mockPasswordResetService.requestPasswordReset,
    ).not.toHaveBeenCalled();
  });

  it('allows request when origin matches allowed web origin', async () => {
    const response = await post(validBody, {
      origin: 'https://app.example.test',
    });
    expect(response.status).toBe(200);
    expect(mockPasswordResetService.requestPasswordReset).toHaveBeenCalled();
  });

  it('returns 429 when rate limiter triggers', async () => {
    mockPasswordResetService.requestPasswordReset.mockRejectedValue(
      passwordResetRateLimited(),
    );

    const response = await post(validBody);
    expect(response.status).toBe(429);

    const body = await response.json();
    expect(body).toMatchObject({
      success: false,
      error: {
        code: 'AUTH.PASSWORD_RESET_RATE_LIMITED',
      },
    });
  });

  it('returns 503 when service is unavailable (e.g. Redis/queue down)', async () => {
    mockPasswordResetService.requestPasswordReset.mockRejectedValue(
      passwordResetUnavailable('Redis connection lost'),
    );

    const response = await post(validBody);
    expect(response.status).toBe(503);

    const body = await response.json();
    expect(body).toMatchObject({
      success: false,
      error: {
        code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
      },
    });
  });

  describe('POST /v1/auth/password-resets', () => {
    const validResetBody = {
      token:
        '54b1f6d3-9bc0-4e3e-862d-9860b73ca593.dGhpcy1pcy1hLXNhbXBsZS1zaWduYXR1cmU',
      newPassword: 'NewValidPassword@123',
    };

    const postReset = (body: unknown, headers?: Record<string, string>) =>
      fetch(`${baseUrl}/v1/auth/password-resets`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://app.example.test',
          ...headers,
        },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });

    it('returns 200 and messageKey when reset succeeds', async () => {
      mockPasswordResetConfirmService.confirm.mockResolvedValueOnce({
        messageKey: 'auth.passwordResetSuccess',
      });

      const response = await postReset(validResetBody);
      expect(response.status).toBe(200);

      const body = await response.json();
      expect(body).toMatchObject({
        success: true,
        data: {
          messageKey: 'auth.passwordResetSuccess',
        },
      });
      expect(mockPasswordResetConfirmService.confirm).toHaveBeenCalledWith(
        validResetBody,
      );
    });

    it('returns 400 when body has invalid password or token', async () => {
      const response = await postReset({
        token: 'invalid-token-format',
        newPassword: 'short',
      });
      expect(response.status).toBe(400);

      const body = (await response.json()) as any;
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('VALIDATION.INVALID_REQUEST');
    });

    it('returns 400 when confirm service throws invalid token domain error', async () => {
      mockPasswordResetConfirmService.confirm.mockRejectedValueOnce(
        passwordResetInvalidToken('Token not found.'),
      );

      const response = await postReset(validResetBody);
      expect(response.status).toBe(400);

      const body = await response.json();
      expect(body).toMatchObject({
        success: false,
        error: {
          code: 'AUTH.PASSWORD_RESET_INVALID_TOKEN',
        },
      });
    });

    it('returns 403 when origin is unauthorized', async () => {
      const response = await postReset(validResetBody, {
        Origin: 'https://evil.attacker.com',
      });
      expect(response.status).toBe(403);
    });
  });
});
