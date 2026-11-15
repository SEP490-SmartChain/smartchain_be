import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { OperationsRecoveryPort } from '@orca/shared';
import { OperationsExceptionService } from './operations-exception.service';

const id = '00000000-0000-4000-8000-000000000001';
const actor: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: id,
  action: 'exception.update',
};

describe('OperationsExceptionService commands', () => {
  function fixture() {
    const exception = {
      id,
      version: 2,
      status: 'RESOLVED',
      tenantId: id,
      warehouseId: id,
      aggregateType: 'order',
      aggregateId: id,
      orderId: id,
      reasonCode: 'ALLOCATION_QUEUE_FAILED',
      evidenceRefs: {},
      assignedToPlatformUserId: null,
      resolutionRef: 'resolved',
      correlationId: id,
      createdAt: new Date(),
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ allowed: true }]),
      operationalException: {
        findFirst: jest.fn().mockResolvedValue(exception),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      exceptionOperation: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => data),
      },
      outboxEvent: { createMany: jest.fn() },
    };
    const db = {
      withOrcaActor: jest.fn(
        async (
          _context: OrcaDatabaseContext,
          work: (tx: Prisma.TransactionClient) => Promise<unknown>,
        ) => work(tx as unknown as Prisma.TransactionClient),
      ),
    };
    const recovery = { recover: jest.fn() };
    return {
      tx,
      exception,
      recovery,
      service: new OperationsExceptionService(
        db as unknown as PrismaService,
        recovery as OperationsRecoveryPort,
      ),
    };
  }

  it('rejects retry of a resolved exception without preparing or enqueueing another effect', async () => {
    const f = fixture();

    await expect(
      f.service.command(actor, id, {
        operationId: id,
        expectedVersion: 2,
        kind: 'RETRY',
        note: 'Carrier restored',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.ALREADY_RESOLVED' });

    expect(f.recovery.recover).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });

  it('rejects stale investigation updates without overwriting another operator', async () => {
    const f = fixture();
    f.tx.operationalException.findFirst.mockResolvedValue({
      ...f.exception,
      status: 'OPEN',
    });

    await expect(
      f.service.command(actor, id, {
        operationId: id,
        expectedVersion: 1,
        kind: 'NOTE',
        note: 'Investigating',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.STALE_VERSION' });

    expect(f.tx.operationalException.updateMany).not.toHaveBeenCalled();
  });

  it('replays a committed retry response without preparing or enqueueing a second effect', async () => {
    const f = fixture();
    f.tx.operationalException.findFirst.mockResolvedValue({
      ...f.exception,
      status: 'OPEN',
      resolutionRef: null,
    });
    f.recovery.recover.mockResolvedValue({
      kind: 'ALLOCATE',
      tenantId: id,
      orderId: id,
    });
    const command = {
      operationId: id,
      expectedVersion: 2,
      kind: 'RETRY' as const,
      note: 'Allocation input repaired',
    };
    const first = await f.service.command(actor, id, command);
    const record = f.tx.exceptionOperation.create.mock.calls[0]?.[0].data;
    f.tx.exceptionOperation.findUnique.mockResolvedValue(record);
    f.tx.operationalException.findFirst.mockResolvedValue({
      ...f.exception,
      version: 3,
      status: 'ASSIGNED',
    });

    await expect(f.service.command(actor, id, command)).resolves.toEqual(first);

    expect(f.recovery.recover).toHaveBeenCalledTimes(1);
    expect(f.tx.outboxEvent.createMany).toHaveBeenCalledTimes(1);
    expect(f.tx.exceptionOperation.create).toHaveBeenCalledTimes(1);
  });

  it('denies replay after live authority is revoked', async () => {
    const f = fixture();
    f.tx.$queryRaw.mockResolvedValue([{ allowed: false }]);

    await expect(
      f.service.command(actor, id, {
        operationId: id,
        expectedVersion: 2,
        kind: 'NOTE',
        note: 'Previously recorded',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.FORBIDDEN' });

    expect(f.tx.exceptionOperation.findUnique).not.toHaveBeenCalled();
    expect(f.tx.operationalException.findFirst).not.toHaveBeenCalled();
  });

  it('refuses manual resolution when source business state is unresolved', async () => {
    const f = fixture();
    f.tx.operationalException.findFirst.mockResolvedValue({
      ...f.exception,
      status: 'OPEN',
    });
    f.tx.$queryRaw
      .mockResolvedValueOnce([{ allowed: true }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ resolved: false }]);

    await expect(
      f.service.command(actor, id, {
        operationId: id,
        expectedVersion: 2,
        kind: 'RESOLVE',
        note: 'Checking carrier',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.BUSINESS_UNRESOLVED' });

    expect(f.tx.exceptionOperation.create).not.toHaveBeenCalled();
    expect(f.tx.operationalException.updateMany).not.toHaveBeenCalled();
  });

  it('does not dispatch arbitrary queue metadata through domain recovery', async () => {
    const f = fixture();
    f.tx.operationalException.findFirst.mockResolvedValue({
      ...f.exception,
      status: 'OPEN',
      aggregateType: 'queue',
    });

    await expect(
      f.service.command(actor, id, {
        operationId: id,
        expectedVersion: 2,
        kind: 'RETRY',
        note: 'Retry unknown handler',
      }),
    ).rejects.toMatchObject({ code: 'OPERATIONS.RETRY_UNSUPPORTED' });

    expect(f.recovery.recover).not.toHaveBeenCalled();
  });
});
