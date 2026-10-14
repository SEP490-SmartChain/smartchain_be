import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import {
  RuleEngine,
  RulesService,
  parseRuleDefinition,
} from '@smartchain/rules';

import { RulesController } from './rules.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '00000000-0000-4000-8000-000000000010';
const sellerId = '00000000-0000-4000-8000-000000000020';
const actor: AuthPrincipal = {
  userId: id,
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['OPS_DISPATCHER'],
  permissions: [],
  email: 'synthetic-simulation@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
  sessionId: id,
};
const input = {
  kind: 'ALLOCATION',
  sample: { sellerId, weightG: 0, codAmountVnd: '0', isCod: false },
};
describe('SS-1089 / SS-1091 simulator HTTP and Swagger', () => {
  let app: INestApplication;
  let url: string;
  const iam = { authenticate: jest.fn() };
  const repository: jest.Mocked<ConstructorParameters<typeof RulesService>[0]> =
    {
      list: jest.fn(),
      get: jest.fn(),
      history: jest.fn(),
      create: jest.fn(),
      change: jest.fn(),
      reorder: jest.fn(),
      effective: jest.fn(),
      published: jest.fn(),
      definitionAt: jest.fn(),
    };
  const cache = { get: jest.fn(), put: jest.fn() };
  const targets = { verify: jest.fn(), list: jest.fn() };
  const headers = {
    authorization: 'Bearer synthetic-access-token',
    'content-type': 'application/json',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RulesController],
      providers: [
        { provide: IamService, useValue: iam },
        {
          provide: RulesService,
          useValue: new RulesService(
            repository,
            cache,
            new RuleEngine(),
            targets,
          ),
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
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/rules/simulate`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor);
    targets.verify.mockResolvedValue(true);
    repository.effective.mockResolvedValue([{ id, version: 2 }]);
    repository.definitionAt.mockResolvedValue(
      parseRuleDefinition({
        name: 'Synthetic allocation',
        kind: 'ALLOCATION',
        warehouseId: null,
        exceptionTenantId: null,
        priority: 0,
        condition: { kind: 'ALL', conditions: [] },
        action: { strategy: 'EXPIRY_FIRST' },
      }),
    );
  });
  afterEach(() => {
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.change).not.toHaveBeenCalled();
    expect(repository.reorder).not.toHaveBeenCalled();
  });
  const post = (body: unknown, suppliedHeaders = headers) =>
    fetch(url, {
      method: 'POST',
      headers: suppliedHeaders,
      body: JSON.stringify(body),
    });
  it('returns HTTP 200 and one success envelope for valid Ops sample facts', async () => {
    const response = await post(input);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: {
        kind: 'ALLOCATION',
        mode: 'PUBLISHED',
        match: { ruleId: id, ruleVersion: 2 },
        pending: ['ALLOCATION_PREVIEW'],
      },
      meta: { path: '/api/v1/rules/simulate' },
    });
  });
  it('returns no match explicitly without inventing a decision', async () => {
    repository.effective.mockResolvedValue([]);
    const response = await post(input);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { match: null, trace: [], carrierServices: [], pending: [] },
    });
  });
  it('does not grant Admin-only allocation simulation but allows carrier preview', async () => {
    iam.authenticate.mockResolvedValue({ ...actor, roles: ['ORCA_ADMIN'] });
    expect((await post(input)).status).toBe(403);
    repository.effective.mockResolvedValue([]);
    expect((await post({ ...input, kind: 'CARRIER' })).status).toBe(200);
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
    'SUPER_ADMIN',
  ] as const)('denies %s before reading policy', async (role) => {
    const tenant = role.startsWith('SELLER');
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: [role],
      actorScope: tenant ? 'TENANT' : 'PLATFORM',
      tenantId: tenant ? sellerId : null,
    });
    expect((await post(input)).status).toBe(403);
    expect(repository.effective).not.toHaveBeenCalled();
  });
  it('denies missing authorization and mixed identity', async () => {
    expect(
      (
        await post(input, {
          'content-type': 'application/json',
        } as typeof headers)
      ).status,
    ).toBe(401);
    iam.authenticate.mockResolvedValue({
      ...actor,
      roles: ['ORCA_ADMIN', 'SELLER_OWNER'],
    });
    expect((await post(input)).status).toBe(403);
  });
  it.each([
    { ...input, kind: 'UNKNOWN' },
    { ...input, tenantId: sellerId },
    { ...input, rules: [] },
    { ...input, sample: { sellerId, tenantId: sellerId } },
    { ...input, sample: { sellerId, weightG: '0' } },
    { ...input, sample: { sellerId, codAmountVnd: 100 } },
    { ...input, sample: { sellerId, isCod: 'false' } },
    { ...input, candidate: { ruleId: id, version: 1, definition: {} } },
    { ...input, candidate: null },
  ])('rejects forged/invalid mock input %# with safe errors', async (body) => {
    const response = await post(body);
    expect(response.status).toBe(400);
    const result: unknown = await response.json();
    expect(result).toMatchObject({
      success: false,
      error: { statusCode: 400 },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /Prisma|stack|synthetic-access-token/,
    );
    expect(repository.effective).not.toHaveBeenCalled();
  });
  it('publishes complete simulation request/response Swagger and the 200 status', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const operation = document.paths['/api/v1/rules/simulate']?.post;
    expect(operation?.responses['200']).toBeDefined();
    expect(operation?.responses['201']).toBeUndefined();
    expect(document.components?.schemas?.RuleSimulationDto).toMatchObject({
      required: ['kind', 'sample'],
    });
    expect(
      document.components?.schemas?.RuleSimulationResponseDto,
    ).toMatchObject({
      properties: { match: { nullable: true }, pending: { type: 'array' } },
    });
  });
});
