import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  EmailVerificationService,
  IamService,
} from '@smartchain/iam';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { EmailVerificationController } from './email-verification.controller';

const mockVerificationService = {
  sendVerificationOtp: jest
    .fn()
    .mockResolvedValue({ messageKey: 'auth.otpSentSuccess' }),
  verifyOtp: jest
    .fn()
    .mockResolvedValue({ messageKey: 'auth.emailVerifiedSuccess' }),
};

const mockIam = {
  authenticate: jest.fn(),
};

describe('EmailVerificationController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [EmailVerificationController],
      providers: [
        {
          provide: EmailVerificationService,
          useValue: mockVerificationService,
        },
        { provide: IamService, useValue: mockIam },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            NODE_ENV: 'test',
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
    await app.init();
    await app.listen(0);

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await app.close();
  });

  it('POST /v1/auth/send-verification returns 200 envelope with normalized email', async () => {
    const res = await fetch(`${baseUrl}/v1/auth/send-verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'User@Example.COM' }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      success: boolean;
      data: { messageKey: string };
    };
    expect(body.success).toBe(true);
    expect(body.data.messageKey).toBe('auth.otpSentSuccess');
    expect(mockVerificationService.sendVerificationOtp).toHaveBeenCalledWith(
      'user@example.com',
    );
  });

  it('POST /v1/auth/verify-email returns 200 envelope on valid input', async () => {
    const res = await fetch(`${baseUrl}/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com', otp: '123456' }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean };
    expect(body.success).toBe(true);
    expect(mockVerificationService.verifyOtp).toHaveBeenCalledWith(
      'user@example.com',
      '123456',
    );
  });

  it('POST /v1/auth/verify-email returns 400 when OTP is not 6 digits', async () => {
    const res = await fetch(`${baseUrl}/v1/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com', otp: '123' }),
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      success: boolean;
      error: { statusCode: number };
    };
    expect(body.success).toBe(false);
    expect(body.error.statusCode).toBe(400);
  });
});
