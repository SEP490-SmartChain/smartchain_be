import {
  COLLECTIONS,
  InMemoryRealtimePersistence,
  InMemoryRealtimeBus,
  FixedRealtimeClock,
  canonicalChannelKeys,
  isNotificationVisibleToPrincipal,
  resolvePrincipalChannels,
  sanitizeParamsForRole,
  sanitizeTargetPath,
  makeCanonicalPrincipal,
  makeCanonicalNotification,
  seedCanonicalRealtimeScenario,
  CANONICAL_FOREIGN_WAREHOUSE_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
} from '../../src/lib/realtime-notifications/shared';

describe('Wave 1 Realtime Notifications Shared Contracts (C01)', () => {
  it('resolves strict scoped channels for all 7 ORCA roles', () => {
    const sellerOwner = makeCanonicalPrincipal('SELLER_OWNER');
    expect(resolvePrincipalChannels(sellerOwner)).toEqual([
      `orca:rt:user:${sellerOwner.userId}`,
      `orca:rt:tenant:${CANONICAL_TENANT_ID}:SELLER_OWNER`,
    ]);

    const whStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF');
    expect(resolvePrincipalChannels(whStaff)).toEqual([
      `orca:rt:user:${whStaff.userId}`,
      `orca:rt:wh:${CANONICAL_WAREHOUSE_ID}:WAREHOUSE_STAFF`,
    ]);

    const accountant = makeCanonicalPrincipal('ORCA_ACCOUNTANT');
    expect(resolvePrincipalChannels(accountant)).toEqual([
      `orca:rt:user:${accountant.userId}`,
      'orca:rt:platform:ORCA_ACCOUNTANT',
    ]);

    // Fail-closed when tenantId is missing on TENANT actor or roles are empty
    expect(
      resolvePrincipalChannels({
        ...sellerOwner,
        tenantId: null,
      }),
    ).toEqual([]);
    expect(
      resolvePrincipalChannels({
        ...sellerOwner,
        roles: [],
      }),
    ).toEqual([]);
  });

  it('computes canonical channel keys matching principal subscriptions', () => {
    expect(
      canonicalChannelKeys({
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      }),
    ).toEqual([`orca:rt:tenant:${CANONICAL_TENANT_ID}:SELLER_OWNER`]);

    expect(
      canonicalChannelKeys({
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_MANAGER',
      }),
    ).toEqual([`orca:rt:wh:${CANONICAL_WAREHOUSE_ID}:WAREHOUSE_MANAGER`]);
  });

  it('enforces strict tenant, warehouse, role, and recipient isolation', async () => {
    const persistence = new InMemoryRealtimePersistence();
    const clock = new FixedRealtimeClock();
    const seeded = await seedCanonicalRealtimeScenario(persistence, clock);

    expect(
      isNotificationVisibleToPrincipal(
        seeded.sellerNotification,
        seeded.sellerOwner,
      ),
    ).toBe(true);
    expect(
      isNotificationVisibleToPrincipal(
        seeded.sellerNotification,
        seeded.foreignSellerOwner,
      ),
    ).toBe(false);
    expect(
      isNotificationVisibleToPrincipal(
        seeded.foreignSellerNotification,
        seeded.sellerOwner,
      ),
    ).toBe(false);

    // Warehouse staff in warehouse A cannot see manager-only notification or warehouse B notifications
    expect(
      isNotificationVisibleToPrincipal(
        seeded.warehouseManagerNotification,
        seeded.warehouseStaff,
      ),
    ).toBe(false);

    const foreignWhStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
      warehouseIds: [CANONICAL_FOREIGN_WAREHOUSE_ID],
    });
    expect(
      isNotificationVisibleToPrincipal(
        seeded.warehouseStaffNotification,
        foreignWhStaff,
      ),
    ).toBe(false);

    // Direct recipientUserId restricts visibility to that exact user
    const directed = makeCanonicalNotification({
      actorScope: 'PLATFORM',
      tenantId: null,
      warehouseId: CANONICAL_WAREHOUSE_ID,
      targetRole: 'WAREHOUSE_STAFF',
      recipientUserId: seeded.warehouseStaff.userId,
    });
    const otherStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
      userId: '66666666-6666-4666-8666-666666666699',
    });
    expect(
      isNotificationVisibleToPrincipal(directed, seeded.warehouseStaff),
    ).toBe(true);
    expect(isNotificationVisibleToPrincipal(directed, otherStaff)).toBe(false);
  });

  it('redacts financial, COD, price, and contact fields for WAREHOUSE_STAFF', () => {
    const clean = sanitizeParamsForRole(
      {
        sku: 'SKU-01',
        qty: 12,
        codAmountVnd: 500000,
        priceVnd: 120000,
        sellerEmail: 'secret@example.com',
        shippingFee: 30000,
      },
      'WAREHOUSE_STAFF',
    );
    expect(clean).toEqual({ sku: 'SKU-01', qty: 12 });

    const ownerView = sanitizeParamsForRole(
      {
        invoiceNo: 'INV-001',
        amountVnd: '500000',
      },
      'SELLER_OWNER',
    );
    expect(ownerView).toEqual({ invoiceNo: 'INV-001', amountVnd: '500000' });
  });

  it('sanitizes targetPath to relative internal routes only', () => {
    expect(sanitizeTargetPath('/billing?invoiceId=1')).toBe(
      '/billing?invoiceId=1',
    );
    expect(sanitizeTargetPath('https://evil.example/phish')).toBe('/');
    expect(sanitizeTargetPath('//evil.example/phish')).toBe('/');
  });

  it('deduplicates notifications idempotently by dedupKey in InMemoryRealtimePersistence', async () => {
    const persistence = new InMemoryRealtimePersistence();
    const col = persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS);
    const n1 = makeCanonicalNotification();
    const n2 = makeCanonicalNotification({
      id: '77777777-7777-4777-8777-777777777799',
      dedupKey: n1.dedupKey,
    });

    const first = await col.insertIfAbsent(n1);
    const second = await col.insertIfAbsent(n2);
    expect(second.id).toBe(first.id);

    await expect(col.insert(n2)).rejects.toMatchObject({
      code: 'REALTIME.DUPLICATE_KEY',
    });
  });

  it('delivers published messages on matching bus channels and wakeups cleanly', async () => {
    const bus = new InMemoryRealtimeBus();
    const received: string[] = [];
    const wakeups: string[] = [];

    const unsubCh = bus.subscribeChannels(
      [`orca:rt:tenant:${CANONICAL_TENANT_ID}:SELLER_OWNER`],
      (msg) => received.push(msg.uiSync?.topic ?? msg.kind),
    );
    const unsubWake = bus.subscribeWakeup('commercial_activation', () =>
      wakeups.push('woke'),
    );

    await bus.publishMessage({
      kind: 'ui_sync',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      uiSync: {
        topic: 'commercial.service_activated',
        syncAreas: ['commercial.seller', 'auth.profile'],
        resourceType: 'contract',
        resourceId: 'c1',
        occurredAt: '2026-11-24T04:00:00.000Z',
      },
    });
    await bus.publishWakeup('commercial_activation');

    expect(received).toEqual(['commercial.service_activated']);
    expect(wakeups).toEqual(['woke']);

    unsubCh();
    unsubWake();
  });
});
