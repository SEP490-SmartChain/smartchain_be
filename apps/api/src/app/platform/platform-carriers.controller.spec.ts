import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { DeploymentEnvironment, TransportMode } from '@prisma/client';

import {
  CarrierManagementService,
  carrierNotFound,
  type CarrierDetailResponseDto,
  type CarrierSummaryResponseDto,
} from '@smartchain/catalog';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import type { CursorPaginatedData } from '@smartchain/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformCarriersController } from './platform-carriers.controller';

const superAdmin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  sessionId: '00000000-0000-4000-8000-000000000002',
  actorScope: 'PLATFORM',
  email: 'superadmin@smartchain.vn',
  fullName: 'Super Administrator',
  phone: null,
  avatarUrl: null,
  roles: ['SUPER_ADMIN'],
  permissions: ['*'],
};

const tenantAdmin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000003',
  tenantId: '00000000-0000-4000-8000-000000000004',
  sessionId: '00000000-0000-4000-8000-000000000005',
  actorScope: 'TENANT',
  email: 'admin@acme.com',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['TENANT_ADMIN'],
  permissions: [],
};

const sampleCarrier: CarrierSummaryResponseDto = {
  id: '00000000-0000-4000-8000-000000000010',
  code: 'GHN',
  name: 'Giao Hàng Nhanh',
  logoUrl: 'https://smartchain.vn/assets/carriers/ghn.png',
  isActive: true,
  endpointsCount: 2,
  servicesCount: 2,
  connectedTenantsCount: 10,
  healthStatus: 'HEALTHY',
  lastHealthCheckAt: null,
  latencyMs: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sampleDetail: CarrierDetailResponseDto = {
  ...sampleCarrier,
  endpoints: [
    {
      id: '00000000-0000-4000-8000-000000000020',
      carrierId: sampleCarrier.id,
      environment: DeploymentEnvironment.SANDBOX,
      baseUrl: 'https://dev-online-gateway.ghn.vn',
      apiVersion: 'v2',
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
  services: [
    {
      id: '00000000-0000-4000-8000-000000000030',
      carrierId: sampleCarrier.id,
      code: 'STANDARD',
      name: 'Giao chuẩn',
      transportMode: TransportMode.ROAD,
      volumetricDivisor: 5000,
      maxWeightG: 20000,
      maxLengthCm: 150,
      maxWidthCm: 100,
      maxHeightCm: 100,
      maxDimensionSumCm: 300,
      isActive: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ],
};

describe('PlatformCarriersController', () => {
  let app: INestApplication;
  let baseUrl: string;

  const mockCarrierService = {
    listCarriers: jest.fn(),
    getCarrierById: jest.fn(),
  };

  const mockIamService = {
    authenticate: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PlatformCarriersController],
      providers: [
        {
          provide: CarrierManagementService,
          useValue: mockCarrierService,
        },
        {
          provide: IamService,
          useValue: mockIamService,
        },
        {
          provide: APP_GUARD,
          useClass: AuthGuard,
        },
        {
          provide: APP_INTERCEPTOR,
          useClass: TransformInterceptor,
        },
        {
          provide: APP_FILTER,
          useClass: HttpExceptionFilter,
        },
        I18nMessageService,
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    const config = new DocumentBuilder()
      .setTitle('Platform Carriers API Test')
      .setVersion('1.0')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);

    await app.init();
    await app.listen(0);
    const addr = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockIamService.authenticate.mockResolvedValue(superAdmin);
  });

  describe('GET /v1/platform/carriers', () => {
    it('returns paginated list of carriers for SUPER_ADMIN in unified envelope', async () => {
      const paginatedData: CursorPaginatedData<CarrierSummaryResponseDto> = {
        items: [sampleCarrier],
        pagination: {
          limit: 10,
          hasNext: false,
          nextCursor: null,
        },
      };
      mockCarrierService.listCarriers.mockResolvedValue(paginatedData);

      const res = await fetch(`${baseUrl}/v1/platform/carriers?limit=10`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      const body = (await res.json()) as {
        success: boolean;
        data: CarrierSummaryResponseDto[];
        meta: {
          pagination: {
            limit: number;
            hasNext: boolean;
            nextCursor: string | null;
          };
        };
      };

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data).toHaveLength(1);
      expect(body.data[0]?.code).toBe('GHN');
      expect(body.meta.pagination.hasNext).toBe(false);
      expect(mockCarrierService.listCarriers).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 10 }),
      );
    });

    it('returns 403 Forbidden when caller is not SUPER_ADMIN', async () => {
      mockIamService.authenticate.mockResolvedValue(tenantAdmin);

      const res = await fetch(`${baseUrl}/v1/platform/carriers`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; statusCode: number };
      };

      expect(res.status).toBe(403);
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('AUTH.FORBIDDEN');
    });

    it('returns 401 Unauthorized when no token is provided', async () => {
      const res = await fetch(`${baseUrl}/v1/platform/carriers`);
      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; statusCode: number };
      };

      expect(res.status).toBe(401);
      expect(body.success).toBe(false);
    });
  });

  describe('GET /v1/platform/carriers/:id', () => {
    it('returns detailed carrier configuration when found', async () => {
      mockCarrierService.getCarrierById.mockResolvedValue(sampleDetail);

      const res = await fetch(
        `${baseUrl}/v1/platform/carriers/${sampleCarrier.id}`,
        {
          headers: { Authorization: 'Bearer test-token' },
        },
      );
      const body = (await res.json()) as {
        success: boolean;
        data: CarrierDetailResponseDto;
      };

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.id).toBe(sampleCarrier.id);
      expect(body.data.endpoints).toHaveLength(1);
      expect(body.data.services).toHaveLength(1);
      expect(mockCarrierService.getCarrierById).toHaveBeenCalledWith(
        sampleCarrier.id,
      );
    });

    it('returns 400 when id is not a valid UUID', async () => {
      const res = await fetch(`${baseUrl}/v1/platform/carriers/invalid-uuid`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      const body = (await res.json()) as {
        success: boolean;
        error: { statusCode: number };
      };

      expect(res.status).toBe(400);
      expect(body.success).toBe(false);
    });

    it('returns 404 when carrier does not exist', async () => {
      const missingId = '00000000-0000-4000-8000-000000000999';
      mockCarrierService.getCarrierById.mockRejectedValue(
        carrierNotFound(missingId),
      );

      const res = await fetch(`${baseUrl}/v1/platform/carriers/${missingId}`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; statusCode: number };
      };

      expect(res.status).toBe(404);
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('CATALOG.CARRIER_NOT_FOUND');
    });
  });
});
