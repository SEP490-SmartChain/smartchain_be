import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { DeploymentEnvironment, TransportMode } from '@prisma/client';

import {
  CarrierCatalogAdminService,
  CarrierManagementService,
  carrierCatalogErrors,
  carrierNotFound,
  type CarrierDetailResponseDto,
  type CarrierSummaryResponseDto,
} from '@orca/catalog';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import type { CursorPaginatedData } from '@orca/shared';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformCarriersController } from './platform-carriers.controller';

const superAdmin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  sessionId: '00000000-0000-4000-8000-000000000002',
  actorScope: 'PLATFORM',
  email: 'superadmin@orca.vn',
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
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};

const sampleCarrier: CarrierSummaryResponseDto = {
  id: '00000000-0000-4000-8000-000000000010',
  code: 'GHN',
  name: 'Giao Hàng Nhanh',
  logoUrl: 'https://orca.vn/assets/carriers/ghn.png',
  isActive: true,
  endpointsCount: 2,
  servicesCount: 2,
  connectedTenantsCount: 10,
  monthlyPurchaseVolumeCount: 0,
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

  const mockCatalogAdmin = {
    createCarrier: jest.fn(),
    updateCarrier: jest.fn(),
    createService: jest.fn(),
    updateService: jest.fn(),
    listZones: jest.fn(),
    listZoneCodes: jest.fn(),
    createZone: jest.fn(),
    updateZone: jest.fn(),
    deleteZone: jest.fn(),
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
          provide: CarrierCatalogAdminService,
          useValue: mockCatalogAdmin,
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
    it('returns paginated list of carriers for ORCA_ADMIN in unified envelope', async () => {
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

    it('returns 403 Forbidden when caller is not ORCA_ADMIN', async () => {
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
  describe('catalogue write endpoints', () => {
    const base = `/v1/platform/carriers`;
    const headers = {
      Authorization: 'Bearer test-token',
      'Content-Type': 'application/json',
    };
    const send = (method: string, path: string, body?: unknown) =>
      fetch(`${baseUrl}${base}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const errorBody = async (res: Response) =>
      (await res.json()) as {
        success: boolean;
        error: { code: string };
        data?: unknown;
      };
    const stamp = '2026-01-01T00:00:00.000Z';

    it('creates a carrier with a normalized code and returns 201', async () => {
      mockCatalogAdmin.createCarrier.mockResolvedValue(sampleDetail);

      const res = await send('POST', '', {
        code: ' viettel_post ',
        name: ' Viettel Post ',
      });

      expect(res.status).toBe(201);
      expect(mockCatalogAdmin.createCarrier).toHaveBeenCalledWith(
        expect.objectContaining({
          actorScope: 'PLATFORM',
          platformUserId: superAdmin.userId,
        }),
        expect.objectContaining({ code: 'VIETTEL_POST', name: 'Viettel Post' }),
      );
    });

    it('rejects an invalid carrier code with 400 and does not call the service', async () => {
      const res = await send('POST', '', { code: '1bad code', name: 'Bad' });

      expect(res.status).toBe(400);
      expect((await errorBody(res)).error.code).toBe(
        'VALIDATION.INVALID_REQUEST',
      );
      expect(mockCatalogAdmin.createCarrier).not.toHaveBeenCalled();
    });

    it('rejects an unknown field on create with 400', async () => {
      const res = await send('POST', '', {
        code: 'ABC',
        name: 'Abc',
        tenantId: 'x',
      });

      expect(res.status).toBe(400);
      expect(mockCatalogAdmin.createCarrier).not.toHaveBeenCalled();
    });

    it('returns 403 for every write when caller is not ORCA_ADMIN', async () => {
      mockIamService.authenticate.mockResolvedValue(tenantAdmin);
      const id = sampleCarrier.id;

      const responses = await Promise.all([
        send('POST', '', { code: 'ABC', name: 'Abc' }),
        send('PATCH', `/${id}`, { isActive: false, expectedUpdatedAt: stamp }),
        send('DELETE', `/${id}/zones/${id}`),
      ]);

      expect(responses.map((r) => r.status)).toEqual([403, 403, 403]);
      expect(mockCatalogAdmin.createCarrier).not.toHaveBeenCalled();
      expect(mockCatalogAdmin.updateCarrier).not.toHaveBeenCalled();
      expect(mockCatalogAdmin.deleteZone).not.toHaveBeenCalled();
    });

    it('rejects an update without expectedUpdatedAt with 400', async () => {
      const res = await send('PATCH', `/${sampleCarrier.id}`, {
        isActive: false,
      });

      expect(res.status).toBe(400);
      expect(mockCatalogAdmin.updateCarrier).not.toHaveBeenCalled();
    });

    it('maps a stale carrier update to 409 CATALOG.CARRIER_STALE_UPDATE', async () => {
      mockCatalogAdmin.updateCarrier.mockRejectedValue(
        carrierCatalogErrors.carrierStaleUpdate(sampleCarrier.id),
      );

      const res = await send('PATCH', `/${sampleCarrier.id}`, {
        isActive: false,
        expectedUpdatedAt: stamp,
      });

      expect(res.status).toBe(409);
      expect((await errorBody(res)).error.code).toBe(
        'CATALOG.CARRIER_STALE_UPDATE',
      );
    });

    it('rejects an out-of-range volumetric divisor with 400', async () => {
      const res = await send('POST', `/${sampleCarrier.id}/services`, {
        code: 'STANDARD',
        name: 'Giao chuẩn',
        transportMode: 'ROAD',
        volumetricDivisor: 10,
      });

      expect(res.status).toBe(400);
      expect(mockCatalogAdmin.createService).not.toHaveBeenCalled();
    });

    it('creates a service and returns 201', async () => {
      mockCatalogAdmin.createService.mockResolvedValue(
        sampleDetail.services[0],
      );

      const res = await send('POST', `/${sampleCarrier.id}/services`, {
        code: 'standard',
        name: 'Giao chuẩn',
        transportMode: 'ROAD',
        volumetricDivisor: 5000,
        maxWeightG: 20000,
        maxLengthCm: null,
      });

      expect(res.status).toBe(201);
      expect(mockCatalogAdmin.createService).toHaveBeenCalledWith(
        expect.anything(),
        sampleCarrier.id,
        expect.objectContaining({ code: 'STANDARD', maxLengthCm: null }),
      );
    });

    it('maps a service in use to 409 CATALOG.SERVICE_IN_USE', async () => {
      mockCatalogAdmin.updateService.mockRejectedValue(
        carrierCatalogErrors.serviceInUse('s'),
      );

      const res = await send(
        'PATCH',
        `/${sampleCarrier.id}/services/${sampleDetail.services[0]?.id}`,
        { volumetricDivisor: 6000, expectedUpdatedAt: stamp },
      );

      expect(res.status).toBe(409);
      expect((await errorBody(res)).error.code).toBe('CATALOG.SERVICE_IN_USE');
    });

    it('lists selectable zone codes', async () => {
      mockCatalogAdmin.listZoneCodes.mockResolvedValue([
        { zone: 'INTER_REGION', routeCount: 3 },
      ]);

      const res = await send('GET', `/${sampleCarrier.id}/zone-codes`);
      const body = (await res.json()) as { data: Array<{ zone: string }> };

      expect(res.status).toBe(200);
      expect(body.data[0]?.zone).toBe('INTER_REGION');
    });

    it('maps an unknown province to 422 CATALOG.PROVINCE_NOT_FOUND', async () => {
      mockCatalogAdmin.createZone.mockRejectedValue(
        carrierCatalogErrors.provinceNotFound(['XX']),
      );

      const res = await send('POST', `/${sampleCarrier.id}/zones`, {
        fromProvince: 'XX',
        toProvince: '01',
        zone: 'inter_region',
        etaDays: 3,
      });

      expect(res.status).toBe(422);
      expect((await errorBody(res)).error.code).toBe(
        'CATALOG.PROVINCE_NOT_FOUND',
      );
      expect(mockCatalogAdmin.createZone).toHaveBeenCalledWith(
        expect.anything(),
        sampleCarrier.id,
        expect.objectContaining({ zone: 'INTER_REGION' }),
      );
    });

    it('returns data null with 200 when a zone route is deleted', async () => {
      mockCatalogAdmin.deleteZone.mockResolvedValue(null);

      const res = await send(
        'DELETE',
        `/${sampleCarrier.id}/zones/${sampleCarrier.id}`,
      );
      const body = (await res.json()) as { success: boolean; data: unknown };

      expect(res.status).toBe(200);
      expect(body).toMatchObject({ success: true, data: null });
    });

    it('rejects a non-UUID zone id with 400', async () => {
      const res = await send('DELETE', `/${sampleCarrier.id}/zones/not-a-uuid`);

      expect(res.status).toBe(400);
      expect(mockCatalogAdmin.deleteZone).not.toHaveBeenCalled();
    });
  });
});
