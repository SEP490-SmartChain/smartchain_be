import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  AuthGuard,
  IamService,
  RegistrationService,
  type RegisterBusinessResponseData,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { TransformInterceptor } from '../common/http/transform.interceptor';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { RegistrationController } from './registration.controller';

const mockIam = {
  authenticate: jest.fn(),
};
const mockRegistration = {
  registerBusiness: jest.fn(),
};

const successResponse: RegisterBusinessResponseData = {
  tenantId: '550e8400-e29b-41d4-a716-446655440000',
  userId: '123e4567-e89b-12d3-a456-426614174000',
  tenantSlug: 'cong-ty-co-phan-orca',
};

describe('RegistrationController HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RegistrationController],
      providers: [
        { provide: IamService, useValue: mockIam },
        { provide: RegistrationService, useValue: mockRegistration },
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
    mockRegistration.registerBusiness.mockResolvedValue(successResponse);
  });

  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}/v1/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
        Connection: 'close',
      },
      body: JSON.stringify(body),
    });

  const validBody = {
    fullName: 'Nguyễn Văn A',
    email: 'admin@techcorp.vn',
    phone: '0901234567',
    companyName: 'Công ty Cổ phần orca',
    password: 'StrongP@ss123!',
  };

  it('returns 200 with data envelope when registration succeeds', async () => {
    const response = await post(validBody);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('connection')).toBe('close');
    expect(body).toMatchObject({
      success: true,
      data: {
        tenantId: successResponse.tenantId,
        userId: successResponse.userId,
        tenantSlug: successResponse.tenantSlug,
      },
    });
    expect(mockRegistration.registerBusiness).toHaveBeenCalledWith(
      expect.objectContaining({ email: validBody.email }),
    );
  });

  it('returns 400 when input is malformed (bad email, weak password)', async () => {
    const response = await post({
      fullName: 'A',
      email: 'not-an-email',
      phone: '123',
      companyName: 'AB',
      password: 'weak',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'VALIDATION.INVALID_REQUEST' },
    });
    expect(mockRegistration.registerBusiness).not.toHaveBeenCalled();
  });

  it('returns 409 when company name or workspace is already in use', async () => {
    mockRegistration.registerBusiness.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'AUTH.COMPANY_NAME_ALREADY_TAKEN',
        message: 'This company or workspace name is already in use.',
        messageKey: 'auth.companyNameAlreadyTaken',
      }),
    );

    const response = await post(validBody);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'AUTH.COMPANY_NAME_ALREADY_TAKEN' },
    });
  });

  it('returns 409 when tax ID is already registered by another workspace', async () => {
    mockRegistration.registerBusiness.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'AUTH.TAX_ID_ALREADY_TAKEN',
        message: 'Tax ID is already registered.',
        messageKey: 'auth.taxIdAlreadyTaken',
      }),
    );

    const response = await post(validBody);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'AUTH.TAX_ID_ALREADY_TAKEN' },
    });
  });

  it('returns 403 when request comes from an untrusted cross-origin', async () => {
    const response = await post(validBody, {
      origin: 'https://evil.attacker.com',
    });
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(response.headers.get('connection')).toBe('close');
    expect(body).toMatchObject({
      success: false,
      error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
    });
    expect(mockRegistration.registerBusiness).not.toHaveBeenCalled();
  });
});
