import type { OrcaRlsContext, PrismaService } from '@orca/db';

import type { AuthPrincipal } from '../domain/auth.types';
import { PlatformStaffRepository } from './platform-staff.repository';

const warehouseId = '00000000-0000-4000-8000-00000000000a';
const otherWarehouseId = '00000000-0000-4000-8000-00000000000b';
const staffId = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-10-08T00:00:00Z');
const actor: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000002',
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  permissions: [],
  email: 'admin@example.test',
  fullName: 'Admin',
  phone: null,
  avatarUrl: null,
  sessionId: 'fixture-session',
};

describe('PlatformStaffRepository.hasActiveAdminEmail', () => {
  it.each([
    { status: 'ACTIVE', roles: ['ORCA_ADMIN'], count: 1, expected: true },
    { status: 'LOCKED', roles: ['ORCA_ADMIN'], count: 1, expected: false },
    { status: 'ACTIVE', roles: ['ORCA_ACCOUNTANT'], count: 1, expected: false },
    {
      status: 'ACTIVE',
      roles: ['ORCA_ADMIN', 'SELLER_OWNER'],
      count: 1,
      expected: false,
    },
    { status: 'ACTIVE', roles: ['ORCA_ADMIN'], count: 2, expected: false },
  ])(
    'accepts only an unambiguous active Admin ($status, $roles, $count)',
    async ({ status, roles, count, expected }) => {
      const tx = {
        platformUser: {
          findMany: jest.fn().mockResolvedValue(
            Array.from({ length: count }, () => ({
              status,
              roleGrants: roles.map((code) => ({ role: { code } })),
            })),
          ),
        },
      };
      const repository = new PlatformStaffRepository({
        withOrcaContext: (
          _context: OrcaRlsContext,
          run: (client: typeof tx) => Promise<unknown>,
        ) => run(tx),
      } as unknown as PrismaService);

      await expect(
        repository.hasActiveAdminEmail(actor, actor.email),
      ).resolves.toBe(expected);
      expect(tx.platformUser.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            email: { equals: actor.email, mode: 'insensitive' },
            deletedAt: null,
          },
          take: 2,
        }),
      );
    },
  );
});

describe('PlatformStaffRepository.replace', () => {
  const tx = {
    $queryRaw: jest.fn(),
    platformUser: { findFirst: jest.fn() },
    warehouse: { findMany: jest.fn() },
    platformUserWarehouse: { updateMany: jest.fn(), createMany: jest.fn() },
    outboxEvent: { createMany: jest.fn() },
  };
  const db = {
    withOrcaContext: jest.fn(
      (
        _context: OrcaRlsContext,
        operation: (transaction: typeof tx) => unknown,
      ) => operation(tx),
    ),
  };
  const repository = new PlatformStaffRepository(
    db as unknown as PrismaService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([]);
    tx.platformUser.findFirst.mockResolvedValue({
      id: staffId,
      email: 'staff@example.test',
      fullName: 'Staff',
      warehouseAssignments: [
        { warehouseId },
        { warehouseId: otherWarehouseId },
      ],
    });
    tx.warehouse.findMany.mockResolvedValue([
      { id: warehouseId },
      { id: otherWarehouseId },
    ]);
  });

  it('returns the current set without writes when UUID casing and order differ', async () => {
    const input = [otherWarehouseId.toUpperCase(), warehouseId.toUpperCase()];

    const result = await repository.replace(actor, staffId, input, now);

    expect(result.warehouseIds).toEqual([warehouseId, otherWarehouseId]);
    expect(input).toEqual([
      otherWarehouseId.toUpperCase(),
      warehouseId.toUpperCase(),
    ]);
    expect(tx.platformUserWarehouse.updateMany).not.toHaveBeenCalled();
    expect(tx.platformUserWarehouse.createMany).not.toHaveBeenCalled();
    expect(tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });

  it('persists and audits canonical UUIDs when a new assignment uses uppercase', async () => {
    tx.platformUser.findFirst.mockResolvedValue({
      id: staffId,
      email: 'staff@example.test',
      fullName: 'Staff',
      warehouseAssignments: [],
    });

    const result = await repository.replace(
      actor,
      staffId,
      [otherWarehouseId.toUpperCase(), warehouseId.toUpperCase()],
      now,
    );

    expect(result.warehouseIds).toEqual([warehouseId, otherWarehouseId]);
    expect(tx.platformUserWarehouse.createMany).toHaveBeenCalledWith({
      data: [warehouseId, otherWarehouseId].map((id) => ({
        platformUserId: staffId,
        warehouseId: id,
        assignedBy: actor.userId,
        assignedAt: now,
      })),
    });
    expect(tx.outboxEvent.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          payload: expect.objectContaining({
            after: { warehouseIds: [warehouseId, otherWarehouseId] },
          }),
        }),
      ],
    });
  });
});
