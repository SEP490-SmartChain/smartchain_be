import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import {
  PlatformDashboardService,
  type SystemDashboardOverviewResponseDto,
} from '@smartchain/platform';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { PlatformDashboardController } from './platform-dashboard.controller';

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

const sampleOverview: SystemDashboardOverviewResponseDto = {
  tenants: {
    total: 50,
    active: 45,
    suspended: 5,
    newLast7Days: 4,
    newLast30Days: 15,
  },
  users: {
    totalUsers: 150,
    status: 'AVAILABLE',
  },
  carriers: {
    totalCarriers: 3,
    activeCarriers: 3,
    activeEndpointsCount: 6,
    activeServicesCount: 6,
    totalConnectedTenants: 22,
    status: 'AVAILABLE',
    carrierErrorRates: [],
    errorRatePercentage: 0.5,
  },
  health: {
    overallStatus: 'HEALTHY',
    database: {
      status: 'UP',
      latencyMs: 2.5,
    },
    redis: {
      status: 'UP',
      latencyMs: 1.2,
    },
    queue: {
      status: 'UP',
      dlqCount: 0,
      activeWorkersCount: 2,
      activeJobsCount: 0,
    },
    uptimeSeconds: 5432.1,
    processUptimeSeconds: 5432.1,
    sla30DayAvailabilityPercentage: null,
    warnings: [],
    checkedAt: '2026-09-15T12:00:00.000Z',
  },
  volume: {
    dlqBacklog: 0,
    dailyOrderVolume: 120,
    throughputPerHour: 120,
    throughputPerMinute: 2.0,
    status: 'AVAILABLE',
    topTenants: [
      {
        tenantId: '00000000-0000-4000-8000-000000000010',
        tenantName: 'Alpha Logistics',
        tenantCode: 'alpha-logistics',
        status: 'ACTIVE',
        orderVolume: 120,
        quotaConsumedPercentage: 60,
      },
    ],
  },
  recentTenants: [
    {
      id: '00000000-0000-4000-8000-000000000010',
      name: 'Alpha Logistics',
      slug: 'alpha-logistics',
      status: 'ACTIVE',
      createdAt: '2026-09-15T10:00:00.000Z',
    },
  ],
};

describe('PlatformDashboardController', () => {
  let app: INestApplication;
  let baseUrl: string;

  const mockDashboardService = {
    getSystemOverview: jest.fn(),
  };

  const mockIamService = {
    authenticate: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PlatformDashboardController],
      providers: [
        {
          provide: PlatformDashboardService,
          useValue: mockDashboardService,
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
      .setTitle('Platform Dashboard API Test')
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
    mockDashboardService.getSystemOverview.mockResolvedValue(sampleOverview);
  });

  describe('GET /v1/platform/dashboard/overview', () => {
    it('returns system dashboard overview for SUPER_ADMIN in unified envelope', async () => {
      const res = await fetch(`${baseUrl}/v1/platform/dashboard/overview`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      const body = (await res.json()) as {
        success: boolean;
        data: SystemDashboardOverviewResponseDto;
      };

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.tenants.total).toBe(50);
      expect(body.data.tenants.active).toBe(45);
      expect(body.data.health.overallStatus).toBe('HEALTHY');
      expect(body.data.carriers.totalCarriers).toBe(3);
      expect(body.data.recentTenants).toHaveLength(1);
      expect(mockDashboardService.getSystemOverview).toHaveBeenCalled();
    });

    it('returns 200 on alias GET /v1/platform/dashboard', async () => {
      const res = await fetch(`${baseUrl}/v1/platform/dashboard`, {
        headers: { Authorization: 'Bearer test-token' },
      });
      const body = (await res.json()) as {
        success: boolean;
        data: SystemDashboardOverviewResponseDto;
      };

      expect(res.status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.data.tenants.total).toBe(50);
    });

    it('returns 403 Forbidden when caller is not SUPER_ADMIN', async () => {
      mockIamService.authenticate.mockResolvedValue(tenantAdmin);

      const res = await fetch(`${baseUrl}/v1/platform/dashboard/overview`, {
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
      const res = await fetch(`${baseUrl}/v1/platform/dashboard/overview`);
      const body = (await res.json()) as {
        success: boolean;
        error: { code: string; statusCode: number };
      };

      expect(res.status).toBe(401);
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('AUTH.UNAUTHENTICATED');
    });
  });
});
