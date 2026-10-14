import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '@smartchain/db';
import { parseRuleDefinition } from '../domain/rule-configuration';
import type { RuleContext } from '../ports/rule-configuration.repository';
import { PrismaRuleConfigurationRepository } from './prisma-rule-configuration.repository';
import { RulesService } from '../services/rules.service';
import { RuleEngine } from '../services/rule-engine.service';

describe('PrismaRuleConfigurationRepository with restricted PostgreSQL RLS', () => {
  let db: PrismaService;
  let owner: PrismaService;
  let repository: PrismaRuleConfigurationRepository;
  const admin: RuleContext = {
    actorScope: 'PLATFORM',
    platformUserId: randomUUID(),
    action: 'rule.read',
  };
  const ops: RuleContext = {
    actorScope: 'PLATFORM',
    platformUserId: randomUUID(),
    action: 'rule.read',
  };
  const denied: RuleContext = {
    actorScope: 'PLATFORM',
    platformUserId: randomUUID(),
    action: 'rule.read',
  };
  const warehouseId = randomUUID();
  const otherWarehouseId = randomUUID();
  let opsRoleId: string;
  const input = (override: Record<string, unknown> = {}) =>
    parseRuleDefinition({
      name: `Policy ${randomUUID()}`,
      kind: 'ALLOCATION',
      warehouseId: null,
      exceptionTenantId: null,
      priority: 0,
      condition: { kind: 'ALL', conditions: [] },
      action: { strategy: 'NEAREST_WAREHOUSE' },
      ...override,
    });

  beforeAll(async () => {
    if (process.env['ORCA_DISPOSABLE_DB'] !== '1')
      throw new Error('Rule integration requires ORCA_DISPOSABLE_DB=1.');
    const appUrl = new URL(
      process.env['RULES_TEST_APP_URL'] ??
        process.env['CATALOG_TEST_APP_URL'] ??
        '',
    );
    const ownerUrl = new URL(
      process.env['RULES_TEST_OWNER_URL'] ??
        process.env['CATALOG_TEST_OWNER_URL'] ??
        '',
    );
    for (const url of [appUrl, ownerUrl]) {
      if (
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        !url.pathname.endsWith('_test')
      )
        throw new Error('Rule tests require a loopback disposable *_test DB.');
    }
    if (appUrl.host !== ownerUrl.host || appUrl.pathname !== ownerUrl.pathname)
      throw new Error(
        'Owner and app roles must address the same disposable database.',
      );
    db = new PrismaService({ datasources: { db: { url: appUrl.toString() } } });
    owner = new PrismaService({
      datasources: { db: { url: ownerUrl.toString() } },
    });
    const roles = await db.$queryRaw<
      { rolsuper: boolean; rolbypassrls: boolean }[]
    >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
    expect(roles).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    for (const [context, code] of [
      [admin, 'ORCA_ADMIN'],
      [ops, 'OPS_DISPATCHER'],
      [denied, 'WAREHOUSE_STAFF'],
    ] as const) {
      const role = await owner.role.upsert({
        where: { code },
        create: { code, name: code },
        update: {},
      });
      await owner.platformUser.create({
        data: {
          id: context.platformUserId,
          email: `${context.platformUserId}@rules.example.test`,
          fullName: 'Synthetic routing actor',
          passwordHash: 'synthetic-test-hash',
          status: 'ACTIVE',
        },
      });
      await owner.platformUserRole.create({
        data: { platformUserId: context.platformUserId, roleId: role.id },
      });
      if (code === 'OPS_DISPATCHER') opsRoleId = role.id;
    }
    for (const id of [warehouseId, otherWarehouseId])
      await owner.warehouse.create({
        data: {
          id,
          ownershipScope: 'PLATFORM',
          tenantId: null,
          code: `RULE-${id}`,
          name: 'Synthetic rule warehouse',
          address: 'Synthetic street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 0,
          longitude: 0,
          dailyCapacity: 10,
        },
      });
    await owner.platformUserWarehouse.create({
      data: { platformUserId: ops.platformUserId, warehouseId },
    });
    repository = new PrismaRuleConfigurationRepository(db);
  });
  afterAll(async () => {
    await db?.$disconnect();
    await owner?.$disconnect();
  });

  it('creates one disabled draft, immutable version and audit outbox in the same transaction', async () => {
    const created = await repository.create(
      admin,
      input(),
      'Create test policy',
    );
    expect(created).toMatchObject({
      version: 1,
      publishedVersion: null,
      isEnabled: false,
    });
    const history = await repository.history(admin, created.id, { limit: 20 });
    expect(history.items).toMatchObject([
      {
        version: 1,
        operation: 'CREATE',
        createdBy: admin.platformUserId,
        reason: 'Create test policy',
      },
    ]);
    const event = await owner.outboxEvent.findFirstOrThrow({
      where: { aggregateId: created.id },
    });
    expect(event).toMatchObject({
      ownerScope: 'PLATFORM',
      tenantId: null,
      type: 'rules.configuration_changed',
    });
    expect(event.payload).toMatchObject({
      actorId: admin.platformUserId,
      before: null,
      after: { version: 1 },
    });
  });

  it('keeps the published configuration effective while a newer draft is edited', async () => {
    const initial = input();
    const created = await repository.create(admin, initial, 'Create policy');
    const published = await repository.change(
      admin,
      created.id,
      1,
      { operation: 'PUBLISH' },
      'Publish policy',
    );
    const edited = await repository.change(
      admin,
      created.id,
      2,
      {
        operation: 'EDIT',
        definition: { ...initial, action: { strategy: 'TOTAL_COST' } },
      },
      'Prepare next policy',
    );
    expect(published).toMatchObject({
      version: 2,
      publishedVersion: 2,
      isEnabled: true,
    });
    expect(edited).toMatchObject({
      version: 3,
      publishedVersion: 2,
      action: { strategy: 'TOTAL_COST' },
    });
    const effective = await repository.effective(admin, 'ALLOCATION');
    expect(effective).toContainEqual({ id: created.id, version: 2 });
    expect((await repository.published(admin, created.id, 2)).action).toEqual({
      strategy: 'NEAREST_WAREHOUSE',
    });
  });

  it('deduplicates concurrent creation retries with one version and one audit event', async () => {
    const key = randomUUID();
    const definition = input();
    const [first, second] = await Promise.all([
      repository.create(admin, definition, 'Create once', key),
      repository.create(admin, definition, 'Create once', key),
    ]);
    expect(first.id).toBe(key);
    expect(second.id).toBe(key);
    expect(
      await owner.routingRuleVersion.count({ where: { ruleId: key } }),
    ).toBe(1);
    expect(await owner.outboxEvent.count({ where: { aggregateId: key } })).toBe(
      1,
    );
  });

  it('rejects reusing a creation key with a different payload or actor', async () => {
    const key = randomUUID();
    const definition = input();
    await repository.create(admin, definition, 'Create once', key);
    await expect(
      repository.create(
        admin,
        { ...definition, priority: 1 },
        'Create once',
        key,
      ),
    ).rejects.toMatchObject({ code: 'RULES.IDEMPOTENCY_CONFLICT' });
    await expect(
      repository.create(ops, definition, 'Create once', key),
    ).rejects.toMatchObject({ code: 'RULES.IDEMPOTENCY_CONFLICT' });
    expect(
      await owner.routingRuleVersion.count({ where: { ruleId: key } }),
    ).toBe(1);
    expect(await owner.outboxEvent.count({ where: { aggregateId: key } })).toBe(
      1,
    );
  });

  it('rolls back by appending a newly published version while preserving historical evidence', async () => {
    const initial = input();
    const created = await repository.create(admin, initial, 'Create policy');
    await repository.change(
      admin,
      created.id,
      1,
      {
        operation: 'EDIT',
        definition: { ...initial, action: { strategy: 'EXPIRY_FIRST' } },
      },
      'Update draft',
    );
    await repository.change(
      admin,
      created.id,
      2,
      { operation: 'PUBLISH' },
      'Publish edited policy',
    );
    const result = await repository.change(
      admin,
      created.id,
      3,
      { operation: 'ROLLBACK', targetVersion: 1 },
      'Restore initial policy',
    );
    expect(result).toMatchObject({
      version: 4,
      publishedVersion: 4,
      action: initial.action,
    });
    const history = await repository.history(admin, created.id, { limit: 20 });
    expect(history.items.map((item) => [item.version, item.operation])).toEqual(
      [
        [4, 'ROLLBACK'],
        [3, 'PUBLISH'],
        [2, 'EDIT'],
        [1, 'CREATE'],
      ],
    );
    expect(history.items.at(-1)?.definition.action).toEqual(initial.action);
  });

  it('disables a rule without deleting its version history', async () => {
    const created = await repository.create(admin, input(), 'Create policy');
    await repository.change(
      admin,
      created.id,
      1,
      { operation: 'PUBLISH' },
      'Publish policy',
    );
    expect(
      await repository.change(
        admin,
        created.id,
        2,
        { operation: 'DISABLE' },
        'Disable policy',
      ),
    ).toMatchObject({ version: 3, isEnabled: false, publishedVersion: null });
    expect(
      (await repository.effective(admin, 'ALLOCATION')).some(
        (item) => item.id === created.id,
      ),
    ).toBe(false);
    expect(
      (await repository.history(admin, created.id, { limit: 20 })).items,
    ).toHaveLength(3);
  });

  it('soft-deletes the policy and retains the deletion audit and versions', async () => {
    const created = await repository.create(admin, input(), 'Create policy');
    await repository.change(
      admin,
      created.id,
      1,
      { operation: 'DELETE' },
      'Retire policy',
    );
    await expect(repository.get(admin, created.id)).rejects.toMatchObject({
      code: 'RULES.NOT_FOUND',
    });
    expect(
      await owner.routingRuleVersion.count({ where: { ruleId: created.id } }),
    ).toBe(2);
    expect(
      (
        await owner.outboxEvent.findMany({ where: { aggregateId: created.id } })
      ).map((event) => event.payload),
    ).toContainEqual(
      expect.objectContaining({ operation: 'DELETE', reason: 'Retire policy' }),
    );
  });

  it('allows only one concurrent edit for the same expected version', async () => {
    const initial = input();
    const created = await repository.create(admin, initial, 'Create policy');
    const outcomes = await Promise.allSettled(
      [1, 2].map((priority) =>
        repository.change(
          admin,
          created.id,
          1,
          { operation: 'EDIT', definition: { ...initial, priority } },
          'Concurrent edit',
        ),
      ),
    );
    expect(
      outcomes.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = outcomes.find((result) => result.status === 'rejected');
    expect(
      rejected?.status === 'rejected' ? rejected.reason : null,
    ).toMatchObject({ code: 'RULES.STALE_VERSION' });
    expect((await repository.get(admin, created.id)).version).toBe(2);
    expect(
      await owner.routingRuleVersion.count({ where: { ruleId: created.id } }),
    ).toBe(2);
    expect(
      await owner.outboxEvent.count({ where: { aggregateId: created.id } }),
    ).toBe(2);
  });

  it('rolls back the whole reordered batch when any expected version is stale', async () => {
    const first = await repository.create(admin, input(), 'First policy');
    const second = await repository.create(admin, input(), 'Second policy');
    await expect(
      repository.reorder(
        admin,
        [
          { id: first.id, expectedVersion: 1, priority: 9 },
          { id: second.id, expectedVersion: 2, priority: 8 },
        ],
        'Reorder policies',
      ),
    ).rejects.toMatchObject({ code: 'RULES.STALE_VERSION' });
    for (const row of [first, second])
      expect(await repository.get(admin, row.id)).toMatchObject({
        version: 1,
        priority: 0,
      });
    expect(
      await owner.routingRuleVersion.count({
        where: { ruleId: { in: [first.id, second.id] } },
      }),
    ).toBe(2);
  });

  it('updates all draft priorities atomically without changing published pointers', async () => {
    const first = await repository.create(admin, input(), 'First policy');
    const second = await repository.create(admin, input(), 'Second policy');
    await repository.change(
      admin,
      first.id,
      1,
      { operation: 'PUBLISH' },
      'Publish policy',
    );
    const result = await repository.reorder(
      admin,
      [
        { id: second.id, expectedVersion: 1, priority: 1 },
        { id: first.id, expectedVersion: 2, priority: 2 },
      ],
      'Reorder policies',
    );
    expect(
      result.map((row) => [
        row.id,
        row.priority,
        row.version,
        row.publishedVersion,
      ]),
    ).toEqual([
      [second.id, 1, 2, null],
      [first.id, 2, 3, 2],
    ]);
  });

  it('inherits warehouse scope for version history and hides unassigned versions even in direct SQL', async () => {
    const own = await repository.create(
      admin,
      input({ warehouseId }),
      'Assigned policy',
    );
    const other = await repository.create(
      admin,
      input({ warehouseId: otherWarehouseId }),
      'Unassigned policy',
    );
    expect((await repository.get(ops, own.id)).id).toBe(own.id);
    await expect(
      repository.history(ops, other.id, { limit: 20 }),
    ).rejects.toMatchObject({ code: 'RULES.NOT_FOUND' });
    const hidden = await db.withOrcaActor(ops, (tx) =>
      tx.routingRuleVersion.findMany({ where: { ruleId: other.id } }),
    );
    expect(hidden).toEqual([]);
    await expect(
      repository.change(
        ops,
        other.id,
        1,
        { operation: 'PUBLISH' },
        'Forbidden publication',
      ),
    ).rejects.toMatchObject({ code: 'RULES.NOT_FOUND' });
  });

  it('rejects stock staff writes and preserves an empty audit trail for the failed operation', async () => {
    const definition = input();
    await expect(
      repository.create(denied, definition, 'Forbidden policy'),
    ).rejects.toBeDefined();
    expect(
      await owner.routingRule.count({ where: { name: definition.name } }),
    ).toBe(0);
  });

  it('rejects an unknown seller exception and rolls back the draft and audit', async () => {
    const definition = input({ exceptionTenantId: randomUUID() });
    await expect(
      repository.create(admin, definition, 'Unknown seller exception'),
    ).rejects.toMatchObject({ code: 'RULES.INVALID_DEPENDENCY' });
    expect(
      await owner.routingRule.count({ where: { name: definition.name } }),
    ).toBe(0);
  });

  it('rejects attempts to rewrite platform version history in PostgreSQL', async () => {
    const created = await repository.create(admin, input(), 'Create policy');
    await expect(
      owner.routingRuleVersion.updateMany({
        where: { ruleId: created.id },
        data: { snapshot: { forged: true } },
      }),
    ).rejects.toBeDefined();
    expect(
      (await repository.history(admin, created.id, { limit: 20 })).items[0]
        ?.reason,
    ).toBe('Create policy');
  });

  it('SS-1092 previews saved and published versions through restricted RLS without changing physical or audit data', async () => {
    const definition = input({ warehouseId });
    const draft = await repository.create(
      admin,
      definition,
      'Create synthetic simulation',
    );
    const published = await repository.change(
      admin,
      draft.id,
      1,
      { operation: 'PUBLISH' },
      'Publish synthetic simulation',
    );
    await repository.change(
      admin,
      draft.id,
      published.version,
      { operation: 'EDIT', definition: input({ warehouseId, priority: 17 }) },
      'Edit synthetic simulation',
    );
    const service = new RulesService(
      repository,
      { get: async () => null, put: async () => undefined },
      new RuleEngine(),
      {
        verify: async () => true,
        list: async () => ({
          items: [],
          pagination: { limit: 100, hasNext: false, nextCursor: null },
        }),
      },
    );
    const actor = {
      userId: ops.platformUserId,
      actorScope: 'PLATFORM' as const,
      tenantId: null,
      roles: ['OPS_DISPATCHER'] as const,
      permissions: [],
      warehouseIds: [warehouseId],
    };
    const counts = async () =>
      Promise.all([
        owner.inventoryStock.count(),
        owner.inventoryTransaction.count(),
        owner.outboxEvent.count(),
        owner.routingRuleVersion.count(),
        owner.inventoryReservation.count(),
      ]);
    const before = await counts();
    const sample = { sellerId: randomUUID(), warehouseId };
    const operational = await service.simulate(actor, {
      kind: 'ALLOCATION',
      sample,
    });
    expect(operational.trace).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: draft.id, ruleVersion: 2 }),
      ]),
    );
    const preview = await service.simulate(actor, {
      kind: 'ALLOCATION',
      sample,
      candidate: { ruleId: draft.id, version: 3 },
    });
    expect(preview).toMatchObject({ mode: 'SAVED_VERSION' });
    expect(preview.trace).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: draft.id,
          ruleVersion: 3,
          priority: 17,
        }),
      ]),
    );
    expect(await repository.get(admin, draft.id)).toMatchObject({
      version: 3,
      publishedVersion: 2,
      isEnabled: true,
    });
    expect(await counts()).toEqual(before);
  });

  it('SS-1092 denies another warehouse saved version and rechecks revoked assignments', async () => {
    const foreign = await repository.create(
      admin,
      input({ warehouseId: otherWarehouseId }),
      'Create foreign simulation',
    );
    const own = await repository.create(
      admin,
      input({ warehouseId }),
      'Create scoped simulation',
    );
    const service = new RulesService(
      repository,
      { get: async () => null, put: async () => undefined },
      new RuleEngine(),
      {
        verify: async () => true,
        list: async () => ({
          items: [],
          pagination: { limit: 100, hasNext: false, nextCursor: null },
        }),
      },
    );
    const actor = {
      userId: ops.platformUserId,
      actorScope: 'PLATFORM' as const,
      tenantId: null,
      roles: ['OPS_DISPATCHER'] as const,
      permissions: [],
      warehouseIds: [warehouseId],
    };
    const command = (ruleId: string) => ({
      kind: 'ALLOCATION',
      sample: { sellerId: randomUUID(), warehouseId },
      candidate: { ruleId, version: 1 },
    });
    await expect(
      service.simulate(actor, command(foreign.id)),
    ).rejects.toMatchObject({ code: 'RULES.NOT_FOUND' });
    expect((await service.simulate(actor, command(own.id))).trace).toEqual(
      expect.arrayContaining([expect.objectContaining({ ruleId: own.id })]),
    );
    const assignment = await owner.platformUserWarehouse.findFirstOrThrow({
      where: {
        platformUserId: ops.platformUserId,
        warehouseId,
        revokedAt: null,
      },
    });
    await owner.platformUserWarehouse.update({
      where: { id: assignment.id },
      data: { revokedAt: new Date() },
    });
    try {
      await expect(
        service.simulate(actor, command(own.id)),
      ).rejects.toMatchObject({ code: 'RULES.NOT_FOUND' });
    } finally {
      await owner.platformUserWarehouse.update({
        where: { id: assignment.id },
        data: { revokedAt: null },
      });
    }
  });

  it('uses live database role grants instead of stale application claims', async () => {
    const created = await repository.create(admin, input(), 'Create policy');
    const freshOpsId = randomUUID();
    await owner.platformUser.create({
      data: {
        id: freshOpsId,
        email: `${freshOpsId}@rules.example.test`,
        fullName: 'Revocation actor',
        passwordHash: 'synthetic-test-hash',
        status: 'ACTIVE',
      },
    });
    const grant = await owner.platformUserRole.create({
      data: { platformUserId: freshOpsId, roleId: opsRoleId },
    });
    const actor: RuleContext = {
      actorScope: 'PLATFORM',
      platformUserId: freshOpsId,
      action: 'rule.read',
    };
    expect((await repository.get(actor, created.id)).id).toBe(created.id);
    await owner.platformUserRole.update({
      where: { id: grant.id },
      data: { revokedAt: new Date() },
    });
    await expect(repository.get(actor, created.id)).rejects.toMatchObject({
      code: 'RULES.NOT_FOUND',
    });
  });
});
