import { type Prisma as PrismaTypes } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { CommercialLifecycleService } from './commercial-lifecycle.service';
import { PlanChangeWorkerService } from './plan-change-worker.service';

const tenantId = '12990001-0000-4000-8000-000000000001';
const contractId = '12990002-0000-4000-8000-000000000001';
const planId = '12990003-0000-4000-8000-000000000001';
const id = '12990004-0000-4000-8000-000000000001';
const owner: AuthPrincipal = {
  actorScope: 'TENANT',
  tenantId,
  userId: id,
  sessionId: id,
  email: 'owner@example.test',
  fullName: 'Synthetic Owner',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const admin: AuthPrincipal = {
  ...owner,
  actorScope: 'PLATFORM',
  tenantId: null,
  roles: ['ORCA_ADMIN'],
};
function fixture() {
  const clock = { now: jest.fn(() => new Date('2026-09-30T16:59:59Z')) };
  const state = { currentContractId: contractId, serviceStatus: 'ACTIVE' };
  const contract = { id: contractId, status: 'ACCEPTED', version: 1 };
  const change = {
    id,
    tenantId,
    contractId,
    planVersionId: planId,
    requestedByUserId: owner.userId,
    status: 'REQUESTED',
    effectiveOn: new Date('2026-10-01'),
  };
  const plan = {
    id: planId,
    warehouseAllowance: 1,
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null,
  };
  const tx = {
    $queryRaw: jest.fn(async () => []),
    $executeRaw: jest.fn(async () => 1),
    tenant: { findUnique: jest.fn(async () => state), update: jest.fn() },
    sellerContract: {
      findUnique: jest.fn(async () => contract),
      findFirst: jest.fn(async () => contract),
      update: jest.fn(),
    },
    sellerPlanChange: {
      findUnique: jest.fn(async (): Promise<typeof change | null> => null),
      findFirst: jest.fn(async (): Promise<typeof change | null> => null),
      create: jest.fn(async () => change),
      update: jest.fn(async () => change),
    },
    servicePlanVersion: {
      findFirst: jest.fn(async () => plan),
      findUnique: jest.fn(async () => plan),
    },
    inventoryStock: {
      groupBy: jest.fn(async (): Promise<{ warehouseId: string }[]> => []),
    },
    user: { findFirst: jest.fn(async () => ({ id: owner.userId })) },
    userRole: {
      findMany: jest.fn(async () => [
        { role: { code: 'SELLER_OWNER', deletedAt: null } },
      ]),
    },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const work = async (
    _context: unknown,
    callback: (client: PrismaTypes.TransactionClient) => Promise<unknown>,
  ) => callback(tx as unknown as PrismaTypes.TransactionClient);
  const db = {
    withOrcaActor: jest.fn(work),
    withSystemJobContext: jest.fn(
      async (
        _job: string,
        _action: string,
        callback: (client: PrismaTypes.TransactionClient) => Promise<unknown>,
      ) => callback(tx as unknown as PrismaTypes.TransactionClient),
    ),
  };
  return {
    tx,
    db,
    clock,
    state,
    contract,
    change,
    plan,
    service: new CommercialLifecycleService(
      db as unknown as PrismaService,
      clock,
    ),
    worker: new PlanChangeWorkerService(db as unknown as PrismaService, clock),
  };
}
const command = { planVersionId: planId, operationKey: id, expectedVersion: 1 };

describe('CommercialLifecycleService plan changes', () => {
  it('requests one next-cycle change and records its audit without modifying the signed contract', async () => {
    const f = fixture();
    await expect(
      f.service.requestPlanChange(owner, command),
    ).resolves.toMatchObject({
      id,
      status: 'REQUESTED',
      effectiveOn: '2026-10-01',
    });
    expect(f.tx.sellerPlanChange.create).toHaveBeenCalledWith({
      data: {
        tenantId,
        contractId,
        planVersionId: planId,
        requestedByUserId: owner.userId,
        effectiveOn: new Date('2026-10-01'),
        operationKey: id,
        status: 'REQUESTED',
      },
    });
    expect(f.tx.sellerContract.update).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ type: 'commercial.plan_change_requested' }),
      ],
    });
  });
  it('replays a committed request after service or contract changes without writing again', async () => {
    const f = fixture();
    f.state.serviceStatus = 'CLOSED';
    f.change.status = 'APPLIED';
    f.tx.sellerPlanChange.findUnique.mockResolvedValue(f.change);
    await expect(
      f.service.requestPlanChange(owner, command),
    ).resolves.toMatchObject({ id, status: 'APPLIED' });
    expect(f.tx.sellerPlanChange.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('rejects changed content under the same operation reference', async () => {
    const f = fixture();
    f.tx.sellerPlanChange.findUnique.mockResolvedValue({
      ...f.change,
      planVersionId: contractId,
    });
    await expect(
      f.service.requestPlanChange(owner, command),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.IDEMPOTENCY_CONFLICT' });
    expect(f.tx.sellerPlanChange.create).not.toHaveBeenCalled();
  });
  it.each(['SELLER_STAFF', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] as const)(
    'rejects a new Owner request by %s',
    async (role) => {
      const f = fixture();
      const actor = role.startsWith('SELLER_')
        ? { ...owner, roles: [role] }
        : { ...admin, roles: [role] };
      await expect(
        f.service.requestPlanChange(actor, command),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      expect(f.db.withOrcaActor).not.toHaveBeenCalled();
    },
  );
  it('rejects a downgrade above occupied warehouse allowance without any writes', async () => {
    const f = fixture();
    f.tx.inventoryStock.groupBy.mockResolvedValue([
      { warehouseId: id },
      { warehouseId: planId },
    ]);
    await expect(
      f.service.requestPlanChange(owner, command),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.DOWNGRADE_OCCUPANCY_EXCEEDED',
    });
    expect(f.tx.sellerPlanChange.create).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('schedules the event for Vietnam midnight instead of seven hours into the new billing period', async () => {
    const f = fixture();
    f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
    await f.service.schedulePlanChange(admin, tenantId, id);
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          availableAt: new Date('2026-09-30T17:00:00Z'),
        }),
      ],
    });
  });
  it.each(['SUSPENDED', 'CLOSED'])(
    'does not schedule new work when service is %s',
    async (status) => {
      const f = fixture();
      f.state.serviceStatus = status;
      f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
      await expect(
        f.service.schedulePlanChange(admin, tenantId, id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PLAN_CHANGE_STALE' });
      expect(f.tx.sellerPlanChange.update).not.toHaveBeenCalled();
    },
  );
  it('rejects an expired unapproved request once with an audit reason, freeing the pending slot', async () => {
    const f = fixture();
    f.clock.now.mockReturnValue(new Date('2026-10-03T00:00:00Z'));
    f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
    await f.service.rejectPlanChange(admin, tenantId, id, {
      expectedVersion: 1,
      reason: 'Request missed cycle cutoff',
    });
    expect(f.tx.sellerPlanChange.update).toHaveBeenCalledWith({
      where: { id },
      data: { status: 'REJECTED' },
    });
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          type: 'commercial.plan_change_rejected',
          payload: expect.objectContaining({
            reason: 'Request missed cycle cutoff',
            actorPlatformUserId: admin.userId,
          }),
        }),
      ],
    });
    f.change.status = 'REJECTED';
    await f.service.rejectPlanChange(admin, tenantId, id, {
      expectedVersion: 1,
      reason: 'Request missed cycle cutoff',
    });
    expect(f.tx.sellerPlanChange.update).toHaveBeenCalledTimes(1);
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledTimes(1);
  });
  it.each(['SCHEDULED', 'APPLIED'])(
    'preserves %s changes when rejection is attempted',
    async (status) => {
      const f = fixture();
      f.change.status = status;
      f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
      await expect(
        f.service.rejectPlanChange(admin, tenantId, id, {
          expectedVersion: 1,
          reason: 'Reject request',
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PLAN_CHANGE_STALE' });
      expect(f.tx.sellerPlanChange.update).not.toHaveBeenCalled();
    },
  );
  it('rejects a stale contract version before rejecting the request', async () => {
    const f = fixture();
    f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
    await expect(
      f.service.rejectPlanChange(admin, tenantId, id, {
        expectedVersion: 9,
        reason: 'Reject request',
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PLAN_CHANGE_STALE' });
    expect(f.tx.sellerPlanChange.update).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it.each([
    owner,
    { ...admin, roles: ['ORCA_ACCOUNTANT'] as AuthPrincipal['roles'] },
  ])('denies rejection outside Admin authority', async (actor) => {
    const f = fixture();
    await expect(
      f.service.rejectPlanChange(actor, tenantId, id, {
        expectedVersion: 1,
        reason: 'Reject request',
      }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(f.db.withOrcaActor).not.toHaveBeenCalled();
  });
  it('requests termination by stopping new intake while preserving stock and balances for settlement', async () => {
    const f = fixture();
    await expect(
      f.service.requestClosure(owner, {
        expectedVersion: 1,
        reason: 'Close after final settlement',
      }),
    ).resolves.toEqual({ contractId, status: 'TERMINATING' });
    expect(f.tx.sellerContract.update).toHaveBeenCalledWith({
      where: { id: contractId },
      data: {
        status: 'TERMINATING',
        closureRequestedAt: f.clock.now(),
        version: { increment: 1 },
      },
    });
    expect(f.tx.tenant.update).toHaveBeenCalledWith({
      where: { id: tenantId },
      data: { serviceStatus: 'SUSPENDED', serviceVersion: { increment: 1 } },
    });
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ type: 'commercial.closure_requested' })],
    });
    expect(f.tx.sellerPlanChange.update).not.toHaveBeenCalled();
  });
});

describe('PlanChangeWorkerService', () => {
  it('waits before the cycle and applies exactly at Vietnam midnight', async () => {
    const f = fixture();
    f.change.status = 'SCHEDULED';
    f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
    expect(await f.worker.applyDue(tenantId, contractId)).toBe('WAITING');
    expect(f.tx.sellerPlanChange.update).not.toHaveBeenCalled();
    f.clock.now.mockReturnValue(new Date('2026-09-30T17:00:00Z'));
    expect(await f.worker.applyDue(tenantId, contractId)).toBe('COMPLETED');
    expect(f.tx.sellerPlanChange.update).toHaveBeenCalledWith({
      where: { id },
      data: { status: 'APPLIED' },
    });
    expect(f.tx.sellerContract.update).not.toHaveBeenCalled();
  });
  it('rejects a downgrade if stock occupancy grew before the effective date', async () => {
    const f = fixture();
    f.change.status = 'SCHEDULED';
    f.clock.now.mockReturnValue(new Date('2026-09-30T17:00:00Z'));
    f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
    f.tx.inventoryStock.groupBy.mockResolvedValue([
      { warehouseId: id },
      { warehouseId: planId },
    ]);
    expect(await f.worker.applyDue(tenantId, contractId)).toBe('STOPPED');
    expect(f.tx.sellerPlanChange.update).toHaveBeenCalledWith({
      where: { id },
      data: { status: 'REJECTED' },
    });
  });
  it('rejects a scheduled plan if its requesting Owner authority has been revoked', async () => {
    const f = fixture();
    f.clock.now.mockReturnValue(new Date('2026-09-30T17:00:00Z'));
    f.tx.sellerPlanChange.findFirst.mockResolvedValue(f.change);
    f.tx.userRole.findMany.mockResolvedValue([]);
    expect(await f.worker.applyDue(tenantId, contractId)).toBe('STOPPED');
    expect(f.tx.sellerPlanChange.update).toHaveBeenCalledWith({
      where: { id },
      data: { status: 'REJECTED' },
    });
  });
});
