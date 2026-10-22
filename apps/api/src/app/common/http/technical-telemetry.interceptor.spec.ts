import 'reflect-metadata';
import { Controller, Post } from '@nestjs/common';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { lastValueFrom, of, throwError } from 'rxjs';
import type { AuthPrincipal } from '@orca/iam';
import { ReportLogService } from '@orca/platform';
import { ApplicationError } from '@orca/shared';
import { Test } from '@nestjs/testing';
import { TechnicalTelemetryInterceptor } from './technical-telemetry.interceptor';

@Controller('v1/warehouses/:warehouseId/scans')
class ScanController {
  @Post('confirm')
  confirm(): void {
    return undefined;
  }
}
@Controller('v1/inventory')
class BodyScanController {
  @Post('counts')
  confirm(): void {
    return undefined;
  }
}
@Controller('v1/reports')
class ViewerController {
  @Post('health')
  read(): void {
    return undefined;
  }
}
const id = '00000000-0000-4000-8000-000000000001';
const principal: AuthPrincipal = {
  userId: id,
  actorScope: 'PLATFORM',
  tenantId: null,
  roles: ['WAREHOUSE_MANAGER'],
  warehouseIds: [id],
  permissions: [],
  sessionId: id,
  email: 'synthetic@example.test',
  fullName: 'Synthetic',
  phone: null,
  avatarUrl: null,
};
describe('SS-1029 technical telemetry privacy and outcome', () => {
  const logs = { observe: jest.fn().mockResolvedValue(undefined) };
  let interceptor: TechnicalTelemetryInterceptor;
  beforeEach(async () => {
    logs.observe.mockClear();
    const module = await Test.createTestingModule({
      providers: [
        TechnicalTelemetryInterceptor,
        { provide: ReportLogService, useValue: logs },
      ],
    }).compile();
    interceptor = module.get(TechnicalTelemetryInterceptor);
  });
  function context(
    user: AuthPrincipal | null = principal,
    resource: {
      params?: Record<string, string>;
      query?: Record<string, unknown>;
      body?: unknown;
    } = {},
    controller: typeof ScanController = ScanController,
  ): ExecutionContextHost {
    return new ExecutionContextHost(
      [
        {
          user,
          method: 'POST',
          url: '/api/v1/warehouses/private/scans/confirm?token=secret',
          headers: {
            authorization: 'Bearer private',
            'x-request-id': 'email@example.test',
          },
          body: { password: 'private', recipientPhone: '+84912345678' },
          params: { warehouseId: id },
          route: { path: '/api/v1/warehouses/:warehouseId/scans/confirm' },
          ...resource,
        },
        { statusCode: 201 },
      ],
      controller,
      controller.prototype.confirm,
    );
  }
  it('records only a registered route template once, including when a global prefix exists', async () => {
    await lastValueFrom(
      interceptor.intercept(context(), { handle: () => of('first', 'second') }),
    );
    expect(logs.observe).toHaveBeenCalledTimes(1);
    expect(logs.observe).toHaveBeenCalledWith(
      expect.objectContaining({
        route: 'v1/warehouses/:warehouseId/scans/confirm',
        kind: 'SCAN',
        warehouseId: id,
        outcome: 'ACCEPTED',
        statusCode: 201,
        correlationId: 'redacted',
      }),
    );
    expect(JSON.stringify(logs.observe.mock.calls)).not.toMatch(
      /secret|private|84912345678|email@example/,
    );
  });
  it.each(['query', 'body'] as const)(
    'records a warehouse supplied in %s without retaining other request data',
    async (source) => {
      await lastValueFrom(
        interceptor.intercept(
          context(
            principal,
            {
              params: {},
              [source]: {
                warehouseId: id,
                token: 'private-token',
                recipientPhone: '+84912345678',
              },
            },
            BodyScanController,
          ),
          { handle: () => of(null) },
        ),
      );
      expect(logs.observe).toHaveBeenCalledWith(
        expect.objectContaining({
          warehouseId: id,
          kind: 'SCAN',
          route: 'v1/inventory/counts',
        }),
      );
      expect(JSON.stringify(logs.observe.mock.calls)).not.toMatch(
        /private-token|84912345678/,
      );
    },
  );
  it('keeps path precedence and does not use lower-priority input to replace an invalid explicit scope', async () => {
    const foreign = '00000000-0000-4000-8000-000000000002';
    await lastValueFrom(
      interceptor.intercept(
        context(principal, {
          query: { warehouseId: foreign },
          body: { warehouseId: foreign },
        }),
        { handle: () => of(null) },
      ),
    );
    expect(logs.observe).toHaveBeenLastCalledWith(
      expect.objectContaining({ warehouseId: id }),
    );
    await lastValueFrom(
      interceptor.intercept(
        context(principal, {
          params: { warehouseId: 'invalid' },
          query: { warehouseId: id },
        }),
        { handle: () => of(null) },
      ),
    );
    expect(logs.observe).toHaveBeenLastCalledWith(
      expect.objectContaining({ warehouseId: null }),
    );
  });
  it.each([
    ['repeated query', { query: { warehouseId: [id, id] } }],
    ['nested query', { query: { warehouseId: { $eq: id } } }],
    ['array body', { body: [{ warehouseId: id }] }],
    [
      'invalid body',
      { body: { warehouseId: '------------------------------------' } },
    ],
    ['missing scope', { body: null }],
  ] as const)(
    'does not coerce %s into a warehouse scope',
    async (_name, resource) => {
      await lastValueFrom(
        interceptor.intercept(context(principal, { params: {}, ...resource }), {
          handle: () => of(null),
        }),
      );
      expect(logs.observe).toHaveBeenCalledWith(
        expect.objectContaining({ warehouseId: null }),
      );
    },
  );
  it('normalizes a valid UUID without changing the authenticated actor or tenant', async () => {
    const warehouse = 'ABCDEF00-0000-4000-8000-000000000001';
    await lastValueFrom(
      interceptor.intercept(
        context(principal, {
          params: {},
          query: { warehouseId: warehouse, tenantId: 'forged' },
        }),
        { handle: () => of(null) },
      ),
    );
    expect(logs.observe).toHaveBeenCalledWith(
      expect.objectContaining({
        warehouseId: warehouse.toLowerCase(),
        actorId: principal.userId,
        tenantId: null,
        ownerScope: 'PLATFORM',
      }),
    );
  });
  it('uses the same application-error HTTP category mapping as the response filter', async () => {
    const error = new ApplicationError({
      category: 'CONFLICT',
      code: 'INVENTORY.CONFLICT',
      message: 'Conflict',
      messageKey: 'common.conflict',
      retryable: false,
    });
    await expect(
      lastValueFrom(
        interceptor.intercept(context(), {
          handle: () => throwError(() => error),
        }),
      ),
    ).rejects.toBe(error);
    expect(logs.observe).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'REJECTED', statusCode: 409 }),
    );
  });
  it('does not recursively record report polling or anonymous calls', async () => {
    await lastValueFrom(
      interceptor.intercept(context(null), { handle: () => of(null) }),
    );
    const viewer = new ExecutionContextHost(
      [{ user: principal, method: 'GET' }, { statusCode: 200 }],
      ViewerController,
      ViewerController.prototype.read,
    );
    await lastValueFrom(
      interceptor.intercept(viewer, { handle: () => of(null) }),
    );
    expect(logs.observe).not.toHaveBeenCalled();
  });
});
