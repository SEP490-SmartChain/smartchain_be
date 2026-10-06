import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { TenantStatus } from '@prisma/client';

import {
  AuthGuard,
  IamService,
  TenantManagementService,
  tenantNotFound,
  invalidTenantStatusTransition,
  type AuthPrincipal,
  type TenantDetailResponseDto,
  type TenantSummaryResponseDto,
} from '@smartchain/iam';
import type { CursorPaginatedData } from '@smartchain/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformTenantsController } from './platform-tenants.controller';

const superAdmin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  sessionId: '00000000-0000-4000-8000-000000000002',
  actorScope: 'PLATFORM',
  email: 'superadmin@smartchain.vn',
  fullName: 'Super Administrator',
  phone: null,
  avatarUrl: null,
  roles: ['ORCA_ADMIN'],
  permissions: ['*'],
};

const tenantAdmin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000003',
  tenantId: '00000000-0000-4000-8000-000000000004',
  sessionId: '00000000-0000-4000-8000-000000000005',
  actorScope: 'TENANT',
  email: 'admin@acme.com',
  fullName: 'Tenant Admin',
  phone: '0901234567',
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};

const sampleDetail: TenantDetailResponseDto = {
  id: '00000000-0000-4000-8000-000000000010',
  name: 'Acme Corp',
  slug: 'acme-corp',
  status: TenantStatus.ACTIVE,
  adminEmail: 'admin@acme.com',
  phone: '0901234567',
  taxId: '0102030405',
  subscription: {
    planCode: 'PRO',
    planName: 'Professional',
    status: 'ACTIVE',
    startDate: '2026-01-01T00:00:00.000Z',
    endDate: null,
  },
  quota: {
    ordersUsed: 150,
    ordersTotal: 5000,
    apiCallsUsed: 1200,
    apiCallsTotal: 50000,
  },
  suspension: null,
  restoration: null,
  aggregates: {
    activeWarehouseCount: 2,
    currentMonthOrderCount: 150,
    connectedCarrierCount: 3,
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sampleSummary: TenantSummaryResponseDto = {
  id: sampleDetail.id,
  name: sampleDetail.name,
  slug: sampleDetail.slug,
  status: sampleDetail.status,
  adminEmail: sampleDetail.adminEmail,
  subscription: sampleDetail.subscription,
  quota: sampleDetail.quota,
  createdAt: sampleDetail.createdAt,
  updatedAt: sampleDetail.updatedAt,
};

describe('PlatformTenantsController HTTP Contract', () => {
  let app: INestApplication;
  let baseUrl: string;

  const mockIam = {
    authenticate: jest.fn(),
  };

  const mockTenantService = {
    listTenants: jest.fn(),
    getTenantByIdOrSlug: jest.fn(),
    updateTenantStatus: jest.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PlatformTenantsController],
      providers: [
        { provide: IamService, useValue: mockIam },
        { provide: TenantManagementService, useValue: mockTenantService },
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
    mockIam.authenticate.mockResolvedValue(superAdmin);
  });

  const authHeader = { authorization: 'Bearer test-super-admin-token' };

  describe('GET /v1/platform/tenants (listTenants)', () => {
    it('returns 200 with standard success envelope and pagination meta', async () => {
      const paginatedData: CursorPaginatedData<TenantSummaryResponseDto> = {
        items: [sampleSummary],
        pagination: { limit: 20, hasNext: false, nextCursor: null },
      };
      mockTenantService.listTenants.mockResolvedValue(paginatedData);

      const response = await fetch(
        `${baseUrl}/v1/platform/tenants?limit=20&sortBy=createdAt&sortOrder=desc`,
        {
          headers: authHeader,
        },
      );

      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json).toMatchObject({
        success: true,
        data: [
          expect.objectContaining({ id: sampleDetail.id, name: 'Acme Corp' }),
        ],
        meta: {
          path: expect.stringContaining('/v1/platform/tenants'),
          requestId: expect.any(String),
          timestamp: expect.any(String),
          pagination: { limit: 20, hasNext: false, nextCursor: null },
        },
      });
      expect(mockTenantService.listTenants).toHaveBeenCalledWith(
        expect.objectContaining({
          limit: 20,
          sortBy: 'createdAt',
          sortOrder: 'desc',
        }),
      );
    });

    it('returns 400 validation error when query parameter is invalid', async () => {
      const response = await fetch(`${baseUrl}/v1/platform/tenants?limit=500`, {
        headers: authHeader,
      });

      expect(response.status).toBe(400);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'VALIDATION.INVALID_REQUEST',
          statusCode: 400,
        },
      });
      expect(mockTenantService.listTenants).not.toHaveBeenCalled();
    });
  });

  describe('GET /v1/platform/tenants/:idOrSlug (getTenantDetail)', () => {
    it('returns 200 with standard success envelope for valid tenant', async () => {
      mockTenantService.getTenantByIdOrSlug.mockResolvedValue(sampleDetail);

      const response = await fetch(
        `${baseUrl}/v1/platform/tenants/${sampleDetail.id}`,
        {
          headers: authHeader,
        },
      );

      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json).toMatchObject({
        success: true,
        data: expect.objectContaining({
          id: sampleDetail.id,
          name: 'Acme Corp',
          status: 'ACTIVE',
        }),
      });
    });

    it('returns 404 error envelope when tenant does not exist', async () => {
      mockTenantService.getTenantByIdOrSlug.mockRejectedValue(
        tenantNotFound('missing-slug'),
      );

      const response = await fetch(
        `${baseUrl}/v1/platform/tenants/missing-slug`,
        {
          headers: authHeader,
        },
      );

      expect(response.status).toBe(404);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'IAM.TENANT_NOT_FOUND',
          statusCode: 404,
        },
      });
    });
  });

  describe('PATCH /v1/platform/tenants/:idOrSlug/status (updateTenantStatus)', () => {
    it('returns 200 with success envelope when suspending with valid reason', async () => {
      const suspendedDetail: TenantDetailResponseDto = {
        ...sampleDetail,
        status: TenantStatus.SUSPENDED,
        suspension: {
          suspendedAt: '2026-09-14T00:00:00.000Z',
          suspendedBy: superAdmin.email,
          reason: 'PAYMENT_DEFAULT',
          internalNote: 'Past due 60 days',
        },
      };
      mockTenantService.updateTenantStatus.mockResolvedValue(suspendedDetail);

      const response = await fetch(
        `${baseUrl}/v1/platform/tenants/${sampleDetail.id}/status`,
        {
          method: 'PATCH',
          headers: {
            ...authHeader,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            status: 'SUSPENDED',
            reason: 'PAYMENT_DEFAULT',
            internalNote: 'Past due 60 days',
          }),
        },
      );

      expect(response.status).toBe(200);
      const json = await response.json();
      expect(json).toMatchObject({
        success: true,
        data: expect.objectContaining({
          id: sampleDetail.id,
          status: 'SUSPENDED',
          suspension: expect.objectContaining({
            reason: 'PAYMENT_DEFAULT',
          }),
        }),
      });
    });

    it('returns 400 validation error when suspension reason is missing or invalid enum', async () => {
      const response = await fetch(
        `${baseUrl}/v1/platform/tenants/${sampleDetail.id}/status`,
        {
          method: 'PATCH',
          headers: {
            ...authHeader,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            status: 'SUSPENDED',
            reason: 'INVALID_REASON',
          }),
        },
      );

      expect(response.status).toBe(400);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'VALIDATION.INVALID_REQUEST',
          statusCode: 400,
        },
      });
      expect(mockTenantService.updateTenantStatus).not.toHaveBeenCalled();
    });

    it('returns 400 validation error when restorationReason is shorter than 10 characters', async () => {
      const response = await fetch(
        `${baseUrl}/v1/platform/tenants/${sampleDetail.id}/status`,
        {
          method: 'PATCH',
          headers: {
            ...authHeader,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            status: 'ACTIVE',
            restorationReason: 'short',
          }),
        },
      );

      expect(response.status).toBe(400);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'VALIDATION.INVALID_REQUEST',
          statusCode: 400,
        },
      });
      expect(mockTenantService.updateTenantStatus).not.toHaveBeenCalled();
    });

    it('returns 409 conflict envelope when tenant is already in requested status', async () => {
      mockTenantService.updateTenantStatus.mockRejectedValue(
        invalidTenantStatusTransition('SUSPENDED', 'SUSPENDED'),
      );

      const response = await fetch(
        `${baseUrl}/v1/platform/tenants/${sampleDetail.id}/status`,
        {
          method: 'PATCH',
          headers: {
            ...authHeader,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            status: 'SUSPENDED',
            reason: 'PAYMENT_DEFAULT',
          }),
        },
      );

      expect(response.status).toBe(409);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'IAM.INVALID_STATUS_TRANSITION',
          statusCode: 409,
        },
      });
    });
  });

  describe('Authentication & Authorization Guards', () => {
    it('returns 401 unauthenticated when no authorization header is provided', async () => {
      const response = await fetch(`${baseUrl}/v1/platform/tenants`);

      expect(response.status).toBe(401);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'AUTH.UNAUTHENTICATED',
          statusCode: 401,
        },
      });
    });

    it('returns 403 forbidden when user does not have ORCA_ADMIN role', async () => {
      mockIam.authenticate.mockResolvedValue(tenantAdmin);

      const response = await fetch(`${baseUrl}/v1/platform/tenants`, {
        headers: { authorization: 'Bearer tenant-admin-token' },
      });

      expect(response.status).toBe(403);
      const json = await response.json();
      expect(json).toMatchObject({
        success: false,
        error: {
          code: 'AUTH.FORBIDDEN',
          statusCode: 403,
        },
      });
      expect(mockTenantService.listTenants).not.toHaveBeenCalled();
    });

    it('returns 403 forbidden for the legacy SUPER_ADMIN platform code', async () => {
      mockIam.authenticate.mockResolvedValue({
        ...superAdmin,
        roles: ['SUPER_ADMIN'],
      });

      const response = await fetch(`${baseUrl}/v1/platform/tenants`, {
        headers: { authorization: 'Bearer legacy-platform-token' },
      });

      expect(response.status).toBe(403);
      expect(mockTenantService.listTenants).not.toHaveBeenCalled();
    });
  });

  describe('OpenAPI Swagger Documentation Contract', () => {
    it('registers endpoints with status codes 200, 400, 401, 403, 404, 409, 422', () => {
      const document = SwaggerModule.createDocument(
        app,
        new DocumentBuilder().setTitle('SmartChain').build(),
      );

      const listPath = document.paths['/api/v1/platform/tenants']?.get;
      const getPath =
        document.paths['/api/v1/platform/tenants/{idOrSlug}']?.get;
      const patchPath =
        document.paths['/api/v1/platform/tenants/{id}/status']?.patch;

      expect(listPath?.responses['200']).toBeDefined();
      expect(listPath?.responses['400']).toBeDefined();
      expect(listPath?.responses['401']).toBeDefined();
      expect(listPath?.responses['403']).toBeDefined();
      expect(listPath?.responses['422']).toBeDefined();

      expect(getPath?.responses['200']).toBeDefined();
      expect(getPath?.responses['404']).toBeDefined();

      expect(patchPath?.responses['200']).toBeDefined();
      expect(patchPath?.responses['400']).toBeDefined();
      expect(patchPath?.responses['409']).toBeDefined();
    });
  });
});
