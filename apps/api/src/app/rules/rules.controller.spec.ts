import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AuthGuard, IamService, type AuthPrincipal } from '@smartchain/iam';
import {
  RulesService,
  ruleError,
  parseRuleDefinition,
} from '@smartchain/rules';
import { RulesController } from './rules.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '00000000-0000-4000-8000-000000000010';
const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  permissions: [],
  email: 'synthetic@rules.example.test',
  fullName: 'Routing actor',
  phone: null,
  avatarUrl: null,
  sessionId: '00000000-0000-4000-8000-000000000002',
};
const definition = {
  name: 'North policy',
  kind: 'ALLOCATION',
  warehouseId: null,
  exceptionTenantId: null,
  priority: 0,
  condition: { kind: 'ALL', conditions: [] },
  action: { strategy: 'NEAREST_WAREHOUSE' },
};
const result = {
  ...definition,
  id,
  version: 1,
  publishedVersion: null,
  isEnabled: false,
  createdAt: '2026-10-11T00:00:00.000Z',
  updatedAt: '2026-10-11T00:00:00.000Z',
};
const headers = {
  authorization: 'Bearer synthetic-access-token',
  'content-type': 'application/json',
};

describe('RulesController HTTP contract', () => {
  let app: INestApplication;
  let url: string;
  const iam = { authenticate: jest.fn() };
  const rules = {
    list: jest.fn(),
    targetsList: jest.fn(),
    get: jest.fn(),
    history: jest.fn(),
    create: jest.fn(),
    edit: jest.fn(),
    publish: jest.fn(),
    disable: jest.fn(),
    rollback: jest.fn(),
    remove: jest.fn(),
    reorder: jest.fn(),
  };
  it('returns only scoped target metadata through the standard pagination envelope', async () => {
    rules.targetsList.mockResolvedValue({
      items: [{ id, name: 'Test service' }],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    const response = await fetch(url + '/targets?kind=CARRIER_SERVICE', {
      headers,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [{ id, name: 'Test service' }],
      meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
    });
    expect(rules.targetsList).toHaveBeenCalledWith(admin, {
      kind: 'CARRIER_SERVICE',
      limit: 20,
    });
  });
  it('rejects unknown metadata target types before invoking the service', async () => {
    const response = await fetch(url + '/targets?kind=CREDENTIALS', {
      headers,
    });
    expect(response.status).toBe(400);
    expect(rules.targetsList).not.toHaveBeenCalled();
  });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [RulesController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: RulesService, useValue: rules },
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
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/rules`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(admin);
    for (const method of [
      'get',
      'edit',
      'publish',
      'disable',
      'rollback',
      'remove',
    ] as const)
      rules[method].mockResolvedValue(result);
    rules.list.mockResolvedValue({
      items: [result],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    rules.history.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    rules.create.mockImplementation(async (_actor, input: unknown) => ({
      ...result,
      ...parseRuleDefinition(input),
    }));
    rules.reorder.mockResolvedValue([result]);
  });

  it('returns a paginated list with envelope metadata for Admin', async () => {
    const response = await fetch(url, { headers });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: [{ id, publishedVersion: null }],
      meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
    });
    expect(rules.list).toHaveBeenCalledWith(
      admin,
      expect.objectContaining({ limit: 20 }),
    );
  });
  it('allows Ops to create a draft with the authenticated platform actor', async () => {
    const actor: AuthPrincipal = { ...admin, roles: ['OPS_DISPATCHER'] };
    iam.authenticate.mockResolvedValue(actor);
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        operationKey: id,
        definition,
        reason: 'Create policy',
      }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { id, version: 1, isEnabled: false },
    });
    expect(rules.create).toHaveBeenCalledWith(
      actor,
      definition,
      'Create policy',
      id,
    );
  });
  it('rejects a client tenant field instead of accepting it as platform ownership', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        operationKey: id,
        definition,
        reason: 'Create policy',
        tenantId: id,
      }),
    });
    expect(response.status).toBe(400);
    expect(rules.create).not.toHaveBeenCalled();
  });
  it('rejects unknown nested definition fields with a safe domain validation error', async () => {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        operationKey: id,
        definition: { ...definition, ownershipScope: 'TENANT' },
        reason: 'Create policy',
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'RULES.INVALID_CONFIGURATION' },
    });
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ] as const)('rejects %s on rule configuration', async (role) => {
    const tenant = role.startsWith('SELLER');
    iam.authenticate.mockResolvedValue({
      ...admin,
      roles: [role],
      tenantId: tenant ? id : null,
      actorScope: tenant ? 'TENANT' : 'PLATFORM',
    });
    const response = await fetch(url, { headers });
    expect(response.status).toBe(403);
    expect(rules.list).not.toHaveBeenCalled();
  });
  it('rejects an unauthenticated request before executing the service', async () => {
    const response = await fetch(url);
    expect(response.status).toBe(401);
    expect(rules.list).not.toHaveBeenCalled();
  });
  it.each(['publish', 'disable', 'rollback'] as const)(
    'passes the expected version and reason to %s',
    async (operation) => {
      const response = await fetch(`${url}/${id}/${operation}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          expectedVersion: 1,
          reason: 'Policy change',
          ...(operation === 'rollback' ? { targetVersion: 1 } : {}),
        }),
      });
      expect(response.status).toBe(201);
      const args = rules[operation].mock.calls[0];
      expect(args?.slice(0, 3)).toEqual([admin, id, 1]);
      expect(args?.at(-1)).toBe('Policy change');
    },
  );
  it('replaces a draft through PATCH with optimistic metadata', async () => {
    const response = await fetch(`${url}/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        definition,
        expectedVersion: 1,
        reason: 'Draft change',
      }),
    });
    expect(response.status).toBe(200);
    expect(rules.edit).toHaveBeenCalledWith(
      admin,
      id,
      1,
      definition,
      'Draft change',
    );
  });
  it('validates version and reason before publication', async () => {
    for (const payload of [
      { expectedVersion: 0, reason: 'Policy change' },
      { expectedVersion: 1, reason: 'x' },
      { expectedVersion: '1', reason: 'Policy change' },
    ]) {
      const response = await fetch(`${url}/${id}/publish`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      expect(response.status).toBe(400);
    }
    expect(rules.publish).not.toHaveBeenCalled();
  });
  it('maps a stale publication to HTTP 409 without leaking internal evidence', async () => {
    rules.publish.mockRejectedValue(ruleError('STALE_VERSION'));
    const response = await fetch(`${url}/${id}/publish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ expectedVersion: 1, reason: 'Policy change' }),
    });
    const body = await response.json();
    expect(response.status).toBe(409);
    expect(body).toMatchObject({ error: { code: 'RULES.STALE_VERSION' } });
    expect(JSON.stringify(body)).not.toMatch(/Prisma|stack|cause/);
  });
  it('routes priority before the UUID detail route and returns one array envelope', async () => {
    const entries = [{ id, expectedVersion: 1, priority: 0 }];
    const response = await fetch(`${url}/priority`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ entries, reason: 'Reorder policy' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: [{ id }],
    });
    expect(rules.reorder).toHaveBeenCalledWith(
      admin,
      expect.arrayContaining([expect.objectContaining(entries[0])]),
      'Reorder policy',
    );
  });
  it('rejects empty reorder batches and invalid nested UUIDs', async () => {
    for (const entries of [
      [],
      [{ id: 'invalid', expectedVersion: 1, priority: 0 }],
    ]) {
      const response = await fetch(`${url}/priority`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ entries, reason: 'Reorder policy' }),
      });
      expect(response.status).toBe(400);
    }
    expect(rules.reorder).not.toHaveBeenCalled();
  });
  it('serves version history as a paginated envelope after parent authorization', async () => {
    const response = await fetch(`${url}/${id}/versions?limit=10`, { headers });
    expect(response.status).toBe(200);
    expect(rules.history).toHaveBeenCalledWith(
      admin,
      id,
      expect.objectContaining({ limit: 10 }),
    );
  });
  it('requires an expected version and reason for a soft delete', async () => {
    const response = await fetch(`${url}/${id}`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ expectedVersion: 1, reason: 'Retire policy' }),
    });
    expect(response.status).toBe(200);
    expect(rules.remove).toHaveBeenCalledWith(admin, id, 1, 'Retire policy');
  });
  it('documents versioned configuration endpoints and their envelope schemas', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    expect(
      document.paths['/api/v1/rules/{id}/publish']?.post?.responses['201'],
    ).toBeDefined();
    expect(
      document.paths['/api/v1/rules/priority']?.put?.responses['200'],
    ).toBeDefined();
    expect(document.components?.schemas?.RuleResponseDto).toMatchObject({
      properties: { publishedVersion: { nullable: true } },
    });
  });
});
