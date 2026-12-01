import 'reflect-metadata';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import { OperationsExceptionService } from '@orca/platform';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { OperationsExceptionsController } from './operations-exceptions.controller';

describe('Operations exceptions HTTP contract', () => {
  let app: INestApplication;
  let url: string;
  const exceptionId = '11111111-2222-c333-e444-555555555555';
  const operationId = '00000000-0000-4000-8000-000000000001';
  const actor: AuthPrincipal = {
    userId: '00000000-0000-4000-8000-000000000002',
    sessionId: '00000000-0000-4000-8000-000000000003',
    tenantId: null,
    actorScope: 'PLATFORM',
    roles: ['WAREHOUSE_MANAGER'],
    warehouseIds: ['00000000-0000-4000-8000-000000000004'],
    permissions: [],
    email: 'test@example.test',
    fullName: 'Test',
    phone: null,
    avatarUrl: null,
  };
  const iam = { authenticate: jest.fn() };
  const service = {
    list: jest.fn().mockResolvedValue({}),
    detail: jest.fn().mockResolvedValue({}),
    command: jest.fn().mockResolvedValue({}),
    correctionSource: jest.fn().mockResolvedValue({}),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OperationsExceptionsController],
      providers: [
        { provide: OperationsExceptionService, useValue: service },
        { provide: IamService, useValue: iam },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        I18nMessageService,
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(actor);
  });

  function request(path: string, body?: unknown) {
    return fetch(`${url}/v1/operations/exceptions${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer fixture',
        'content-type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  it('accepts a database-generated exception key in the cursor and detail path', async () => {
    expect((await request(`?afterId=${exceptionId}`)).status).toBe(200);
    expect(service.list).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'exception.read' }),
      expect.objectContaining({ afterId: exceptionId }),
    );
    expect((await request(`/${exceptionId}`)).status).toBe(200);
    expect(service.detail).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'exception.read' }),
      exceptionId,
    );
  });

  it('rejects malformed keys and requires a version 4 operation ID', async () => {
    expect((await request('?afterId=invalid')).status).toBe(400);
    expect((await request('/invalid')).status).toBe(400);
    iam.authenticate.mockResolvedValue({ ...actor, roles: ['OPS_DISPATCHER'] });
    expect(
      (
        await request(`/${exceptionId}/operations`, {
          operationId: exceptionId,
          expectedVersion: 1,
          kind: 'NOTE',
          note: 'Investigated',
        })
      ).status,
    ).toBe(400);
    expect(service.list).not.toHaveBeenCalled();
    expect(service.detail).not.toHaveBeenCalled();
    expect(service.command).not.toHaveBeenCalled();
  });

  it('keeps Manager read-only and accepts the same exception key for Ops mutations', async () => {
    const note = {
      operationId,
      expectedVersion: 1,
      kind: 'NOTE',
      note: 'Investigated',
    };
    expect((await request(`/${exceptionId}/operations`, note)).status).toBe(
      403,
    );
    expect(service.command).not.toHaveBeenCalled();

    iam.authenticate.mockResolvedValue({ ...actor, roles: ['OPS_DISPATCHER'] });
    expect((await request(`/${exceptionId}/operations`, note)).status).toBe(
      200,
    );
    expect((await request(`/${exceptionId}/correction`)).status).toBe(200);
    const correction = {
      operationId,
      expectedVersion: 1,
      expectedOrderVersion: 2,
      recipientAddress: 'Test delivery address',
      toProvinceCode: '01',
      toWardCode: '00001',
      note: 'Corrected',
    };
    expect(
      (await request(`/${exceptionId}/correction`, correction)).status,
    ).toBe(200);
    expect(service.command).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'exception.update' }),
      exceptionId,
      expect.objectContaining({
        correction: expect.objectContaining({ expectedOrderVersion: 2 }),
      }),
    );
  });
});
