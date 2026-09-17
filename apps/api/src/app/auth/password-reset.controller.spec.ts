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
  passwordResetConfirmationMismatch,
  passwordResetRateLimited,
  passwordResetSameAsCurrent,
  passwordResetTokenInvalid,
  passwordResetUnavailable,
  type ResetConfirmResult,
  type ResetRequestResult,
} from '@smartchain/iam';

import { LoggerModule, Logger as PinoLogger } from 'nestjs-pino';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { createLoggerParams } from '../config/logger.config';
import { PasswordResetController } from './password-reset.controller';

const mockIam = {
  authenticate: jest.fn(),
};

const mockPasswordResetService = {
  requestPasswordReset: jest.fn(),
};

const mockPasswordResetConfirmService = {
  confirmPasswordReset: jest.fn(),
  verifyResetToken: jest.fn(),
};

const successResponse: ResetRequestResult = {
  messageKey: 'auth.passwordResetRequested',
};

const confirmSuccessResponse: ResetConfirmResult = {
  messageKey: 'auth.passwordResetConfirmed',
};

describe('PasswordResetController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const testConfig = new ConfigService({
      NODE_ENV: 'production',
      AUTH_WEB_ORIGIN: 'https://app.example.test',
      LOG_LEVEL: 'silent',
    });

    const module = await Test.createTestingModule({
      imports: [
        LoggerModule.forRootAsync({
          useFactory: () => createLoggerParams(testConfig),
        }),
      ],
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
          useValue: testConfig,
        },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();

    app = module.createNestApplication();
    app.useLogger(app.get(PinoLogger));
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
    mockPasswordResetConfirmService.confirmPasswordReset.mockResolvedValue(
      confirmSuccessResponse,
    );
    mockPasswordResetConfirmService.verifyResetToken.mockResolvedValue({
      valid: true,
    });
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

  it('propagates custom valid x-request-id matching response header and envelope meta', async () => {
    const validCustomId = 'custom-correlation-id-999';
    const response = await post(validBody, { 'x-request-id': validCustomId });
    const body = (await response.json()) as { meta: { requestId: string } };

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toBe(validCustomId);
    expect(body.meta.requestId).toBe(validCustomId);
    expect(mockPasswordResetService.requestPasswordReset).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ requestId: validCustomId }),
    );
  });

  it('normalizes malformed x-request-id (overly long) via logger middleware, aligning response header and envelope meta', async () => {
    const malformedId = 'a'.repeat(129);
    const response = await post(validBody, { 'x-request-id': malformedId });
    const body = (await response.json()) as { meta: { requestId: string } };

    expect(response.status).toBe(200);
    const assignedId = response.headers.get('x-request-id');
    expect(assignedId).toBeDefined();
    expect(assignedId).not.toBe(malformedId);
    expect(body.meta.requestId).toBe(assignedId);
    expect(mockPasswordResetService.requestPasswordReset).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ requestId: assignedId }),
    );
  });

  it('normalizes uppercase email and strips whitespace via DTO transform', async () => {
    await post({ email: '  MIXED.case@EXAMPLE.test  ' });

    expect(mockPasswordResetService.requestPasswordReset).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'mixed.case@example.test' }),
      expect.anything(),
    );
  });

  it('returns 400 with VALIDATION.INVALID_REQUEST when email is missing', async () => {
    const response = await post({});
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

  it('returns 400 when email format is invalid', async () => {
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

  it('returns 403 when Content-Type is not application/json', async () => {
    const response = await post(
      'email=user%40example.test',
      {},
      'application/x-www-form-urlencoded',
    );
    expect(response.status).toBe(403);
    expect(
      mockPasswordResetService.requestPasswordReset,
    ).not.toHaveBeenCalled();
  });

  it('maps rate limit domain error to 429 with retry-after header', async () => {
    mockPasswordResetService.requestPasswordReset.mockRejectedValue(
      passwordResetRateLimited(60),
    );

    const response = await post(validBody);
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');

    const body = await response.json();
    expect(body).toMatchObject({
      success: false,
      error: {
        code: 'AUTH.PASSWORD_RESET_RATE_LIMITED',
      },
    });
  });

  it('maps unavailable domain error to 503 without leaking details', async () => {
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

  describe('POST /v1/auth/reset-password', () => {
    const postConfirm = (body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${baseUrl}/v1/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });

    const validConfirmBody = {
      token: 'delivery-id-0123456789.mac-value-abcdef',
      newPassword: 'NewPassw0rd!',
      confirmNewPassword: 'NewPassw0rd!',
    };

    it('is public, returns 200 with envelope and sets Cache-Control: no-store', async () => {
      const response = await postConfirm(validConfirmBody);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(body).toMatchObject({
        success: true,
        data: { messageKey: 'auth.passwordResetConfirmed' },
      });
      expect(
        mockPasswordResetConfirmService.confirmPasswordReset,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          token: validConfirmBody.token,
          newPassword: validConfirmBody.newPassword,
          confirmNewPassword: validConfirmBody.confirmNewPassword,
        }),
        expect.objectContaining({
          requestId: expect.any(String),
          peerIp: expect.any(String),
        }),
      );
    });

    it('returns 400 when token is missing', async () => {
      const response = await postConfirm({
        newPassword: 'NewPassw0rd!',
        confirmNewPassword: 'NewPassw0rd!',
      });
      expect(response.status).toBe(400);
      expect(
        mockPasswordResetConfirmService.confirmPasswordReset,
      ).not.toHaveBeenCalled();
    });

    it('returns 400 when confirmNewPassword is missing', async () => {
      const response = await postConfirm({
        token: validConfirmBody.token,
        newPassword: 'NewPassw0rd!',
      });
      expect(response.status).toBe(400);
      expect(
        mockPasswordResetConfirmService.confirmPasswordReset,
      ).not.toHaveBeenCalled();
    });

    it('returns 400 when the new password does not meet complexity rules', async () => {
      const response = await postConfirm({
        token: validConfirmBody.token,
        newPassword: 'weak',
        confirmNewPassword: 'weak',
      });
      expect(response.status).toBe(400);
      expect(
        mockPasswordResetConfirmService.confirmPasswordReset,
      ).not.toHaveBeenCalled();
    });

    it('returns 403 when origin does not match allowed web origin', async () => {
      const response = await postConfirm(validConfirmBody, {
        origin: 'https://evil.hacker.com',
      });
      expect(response.status).toBe(403);
      expect(
        mockPasswordResetConfirmService.confirmPasswordReset,
      ).not.toHaveBeenCalled();
    });

    it('maps token invalid domain error to 400 without leaking the reason', async () => {
      mockPasswordResetConfirmService.confirmPasswordReset.mockRejectedValue(
        passwordResetTokenInvalid(),
      );

      const response = await postConfirm(validConfirmBody);
      expect(response.status).toBe(400);

      const body = await response.json();
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.PASSWORD_RESET_TOKEN_INVALID' },
      });
    });

    it('maps same-as-current domain error to 400', async () => {
      mockPasswordResetConfirmService.confirmPasswordReset.mockRejectedValue(
        passwordResetSameAsCurrent(),
      );

      const response = await postConfirm(validConfirmBody);
      expect(response.status).toBe(400);

      const body = await response.json();
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.PASSWORD_RESET_SAME_AS_CURRENT' },
      });
    });

    it('maps confirmation mismatch domain error to 400', async () => {
      mockPasswordResetConfirmService.confirmPasswordReset.mockRejectedValue(
        passwordResetConfirmationMismatch(),
      );

      const response = await postConfirm(validConfirmBody);
      expect(response.status).toBe(400);

      const body = await response.json();
      expect(body).toMatchObject({
        success: false,
        error: { code: 'AUTH.PASSWORD_RESET_CONFIRMATION_MISMATCH' },
      });
    });

    it('maps rate limit domain error to 429', async () => {
      mockPasswordResetConfirmService.confirmPasswordReset.mockRejectedValue(
        passwordResetRateLimited(60),
      );

      const response = await postConfirm(validConfirmBody);
      expect(response.status).toBe(429);
    });
  });

  describe('GET /v1/auth/verify-reset-token', () => {
    const validToken = 'delivery-id-0123456789.mac-value-abcdef';
    const getVerify = (token: string, headers: Record<string, string> = {}) =>
      fetch(
        `${baseUrl}/v1/auth/verify-reset-token?token=${encodeURIComponent(token)}`,
        { headers },
      );

    it('is public, returns 200 with envelope and sets Cache-Control: no-store', async () => {
      const response = await getVerify(validToken);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('no-store');
      expect(body).toMatchObject({ success: true, data: { valid: true } });
      expect(
        mockPasswordResetConfirmService.verifyResetToken,
      ).toHaveBeenCalledWith(
        validToken,
        expect.objectContaining({
          requestId: expect.any(String),
          peerIp: expect.any(String),
        }),
      );
    });

    it('returns data.valid=false when the service reports the token is not usable', async () => {
      mockPasswordResetConfirmService.verifyResetToken.mockResolvedValue({
        valid: false,
      });

      const response = await getVerify(validToken);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({ success: true, data: { valid: false } });
    });

    it('returns 400 when token query param is missing', async () => {
      const response = await fetch(`${baseUrl}/v1/auth/verify-reset-token`);
      expect(response.status).toBe(400);
      expect(
        mockPasswordResetConfirmService.verifyResetToken,
      ).not.toHaveBeenCalled();
    });

    it('returns 403 when origin does not match allowed web origin, without requiring JSON content-type', async () => {
      const response = await getVerify(validToken, {
        origin: 'https://evil.hacker.com',
      });
      expect(response.status).toBe(403);
      expect(
        mockPasswordResetConfirmService.verifyResetToken,
      ).not.toHaveBeenCalled();
    });

    it('allows the request when origin matches allowed web origin (no Content-Type header on GET)', async () => {
      const response = await getVerify(validToken, {
        origin: 'https://app.example.test',
      });
      expect(response.status).toBe(200);
      expect(
        mockPasswordResetConfirmService.verifyResetToken,
      ).toHaveBeenCalled();
    });

    it('maps rate limit domain error to 429', async () => {
      mockPasswordResetConfirmService.verifyResetToken.mockRejectedValue(
        passwordResetRateLimited(60),
      );

      const response = await getVerify(validToken);
      expect(response.status).toBe(429);
    });
  });
});
