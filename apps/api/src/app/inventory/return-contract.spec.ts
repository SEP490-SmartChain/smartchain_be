import 'reflect-metadata';
import { ValidationPipe, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { OrcaActionGuard, type AuthPrincipal } from '@orca/iam';
import {
  ReturnRequestDto,
  ReturnAuthorizeDto,
  RecallNotifyDto,
  ReturnInspectDto,
  ReturnStockDto,
} from '@orca/inventory';
import {
  ReturnWorkflowController,
  ReturnWarehousesController,
} from './return-workflow.controller';
import { LotTraceController } from './lot-trace.controller';

const id = '00000000-0000-4000-8000-000000000001',
  wh = '00000000-0000-4000-8000-000000000002';
const roles = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
] as const;
const returnRoles = {
  label: ['SELLER_OWNER'],
  list: [
    'SELLER_OWNER',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ],
  eligible: ['SELLER_OWNER', 'OPS_DISPATCHER'],
  pickupDefault: ['SELLER_OWNER', 'OPS_DISPATCHER'],
  request: ['SELLER_OWNER', 'OPS_DISPATCHER'],
  authorize: ['OPS_DISPATCHER'],
  arrive: ['WAREHOUSE_STAFF'],
  evidence: ['WAREHOUSE_STAFF'],
  download: [
    'SELLER_OWNER',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ],
  inspect: ['WAREHOUSE_STAFF'],
  review: ['WAREHOUSE_MANAGER'],
  confirm: ['WAREHOUSE_STAFF'],
} satisfies Record<string, readonly string[]>;
function check(
  handler: (...args: never[]) => unknown,
  controller: object,
  role: AuthPrincipal['roles'][number],
  assigned = true,
): boolean {
  const user: AuthPrincipal = {
    userId: id,
    actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER') ? id : null,
    roles: [role],
    permissions: [],
    warehouseIds: assigned ? [wh] : [],
    email: 'synthetic@example.test',
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
    sessionId: id,
  };
  // This structural test uses the real guard and controller metadata without a listening HTTP socket.
  const context = {
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({
      getRequest: () => ({ user, params: { warehouseId: wh } }),
    }),
  } as unknown as ExecutionContext;
  // The action grant returns.update is shared by authorize (OPS) and cancel (SELLER_OWNER),
  // so the route-level role metadata is enforced here as well.
  const requiredRoles = new Reflector().getAllAndOverride<string[] | undefined>(
    'iam.roles',
    [handler as Function, controller as Function], // eslint-disable-line @typescript-eslint/no-unsafe-function-type
  );
  if (
    requiredRoles &&
    !requiredRoles.some((r) => user.roles.some((held) => held === r))
  )
    throw Object.assign(new Error('AUTH.FORBIDDEN'), {
      code: 'AUTH.FORBIDDEN',
    });
  return new OrcaActionGuard(new Reflector()).canActivate(context);
}
describe('P3 API validation and live action metadata', () => {
  for (const [name, allowed] of Object.entries(returnRoles))
    for (const role of roles) {
      it(`${name} ${allowed.includes(role) ? 'allows' : 'denies'} ${role}`, () => {
        const handler =
          ReturnWorkflowController.prototype[name as keyof typeof returnRoles];
        if (allowed.includes(role))
          expect(check(handler, ReturnWorkflowController, role)).toBe(true);
        else
          expect(() => check(handler, ReturnWorkflowController, role)).toThrow(
            expect.objectContaining({ code: 'AUTH.FORBIDDEN' }),
          );
      });
    }
  it('denies a revoked warehouse before operational writes', () => {
    expect(() =>
      check(
        ReturnWorkflowController.prototype.arrive,
        ReturnWorkflowController,
        'WAREHOUSE_STAFF',
        false,
      ),
    ).toThrow(expect.objectContaining({ code: 'AUTH.FORBIDDEN' }));
    expect(() =>
      check(
        LotTraceController.prototype.recall,
        LotTraceController,
        'OPS_DISPATCHER',
        false,
      ),
    ).toThrow(expect.objectContaining({ code: 'AUTH.FORBIDDEN' }));
  });
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  const request = {
    operationId: id,
    fulfillmentOrderId: id,
    reason: 'Synthetic return',
    lines: [{ fulfillmentItemLotId: id, qty: 1 }],
    pickup: {
      name: 'Synthetic',
      phone: '0000000000',
      address: 'Synthetic address',
      provinceCode: '01',
      wardCode: '00001',
    },
  };
  it('accepts bounded original provenance and rejects client seller scope or negative quantities', async () => {
    expect(
      await pipe.transform(request, {
        type: 'body',
        metatype: ReturnRequestDto,
      }),
    ).toMatchObject(request);
    await expect(
      pipe.transform(
        { ...request, tenantId: id },
        { type: 'body', metatype: ReturnRequestDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      pipe.transform(
        { ...request, lines: [{ fulfillmentItemLotId: id, qty: -1 }] },
        { type: 'body', metatype: ReturnRequestDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      pipe.transform(
        { ...request, pickup: null },
        { type: 'body', metatype: ReturnRequestDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('rejects missing evidence and physical scans at the transport boundary', async () => {
    await expect(
      pipe.transform(
        {
          operationId: id,
          expectedVersion: 1,
          lineId: id,
          receivedQty: 1,
          classification: 'ACCEPTED',
        },
        { type: 'body', metatype: ReturnInspectDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      pipe.transform(
        {
          operationId: id,
          expectedVersion: 1,
          lineId: id,
          toBinId: id,
          destination: 'SELLABLE',
          binScan: '',
          skuScan: '',
          lotScan: '',
        },
        { type: 'body', metatype: ReturnStockDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
  it('requires bounded reverse measurements and rejects client-controlled notification recipients', async () => {
    for (const parcel of [
      undefined,
      { weightG: 0, lengthCm: 10, widthCm: 10, heightCm: 10 },
      { weightG: 500, lengthCm: 201, widthCm: 10, heightCm: 10 },
    ])
      await expect(
        pipe.transform(
          { operationId: id, expectedVersion: 1, parcel },
          { type: 'body', metatype: ReturnAuthorizeDto },
        ),
      ).rejects.toMatchObject({ status: 400 });
    await expect(
      pipe.transform(
        { operationId: id, expectedVersion: 1, recipient: '0900000000' },
        { type: 'body', metatype: RecallNotifyDto },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  for (const role of roles) {
    it(`warehouses ${role === 'SELLER_OWNER' ? 'allows' : 'denies'} ${role}`, () => {
      const handler = ReturnWarehousesController.prototype.warehouses;
      if (role === 'SELLER_OWNER') {
        expect(check(handler, ReturnWarehousesController, role)).toBe(true);
      } else {
        expect(() =>
          check(handler, ReturnWarehousesController, role),
        ).toThrow();
      }
    });
  }
});
