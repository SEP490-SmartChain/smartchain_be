import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { PrismaService, OrcaPlatformRlsContext } from '@orca/db';

import {
  CarrierWebhookSettingsService,
  webhookTokenHash,
} from './carrier-webhook-settings.service';
import { CarrierWebhookService } from './carrier-webhook.service';

const context: OrcaPlatformRlsContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000001',
  action: 'carrier.update',
};
const token = 'synthetic-webhook-secret-0123456789012345';
const base = {
  publicBaseUrl: 'https://api.example.test',
  enabled: true,
  expectedVersion: 0,
  token,
};
const withoutToken = {
  publicBaseUrl: base.publicBaseUrl,
  enabled: true,
  expectedVersion: 0,
};
function setup(environment: Record<string, string> = {}) {
  const rows = new Map<string, string>();
  const settings = {
    findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
      rows.has(where.key)
        ? { key: where.key, value: rows.get(where.key) }
        : null,
    ),
    findMany: jest.fn(async ({ where }: { where: { key: { in: string[] } } }) =>
      [...rows]
        .filter(([key]) => where.key.in.includes(key))
        .map(([key, value]) => ({ key, value })),
    ),
    createMany: jest.fn(
      async ({ data }: { data: { key: string; value: string }[] }) => {
        const row = data[0];
        if (!row || rows.has(row.key)) return { count: 0 };
        rows.set(row.key, row.value);
        return { count: 1 };
      },
    ),
    updateMany: jest.fn(
      async ({
        where,
        data,
      }: {
        where: { key: string; value: string };
        data: { value: string };
      }) => {
        if (rows.get(where.key) !== where.value) return { count: 0 };
        rows.set(where.key, data.value);
        return { count: 1 };
      },
    ),
  };
  const allowed = jest.fn().mockResolvedValue([{ allowed: true }]);
  const createMany = jest.fn().mockResolvedValue({ count: 1 });
  const tx = { $queryRaw: allowed, systemSetting: settings };
  const prisma = {
    systemSetting: settings,
    withOrcaContext: jest.fn(
      (_context: unknown, fn: (tx: unknown) => unknown) => fn(tx),
    ),
    $transaction: jest.fn((fn: (tx: unknown) => unknown) =>
      fn({ $queryRaw: jest.fn(), carrierWebhookReceipt: { createMany } }),
    ),
  };
  const config = new ConfigService(environment);
  const service = new CarrierWebhookSettingsService(
    prisma as unknown as PrismaService,
    config,
  );
  const receiver = new CarrierWebhookService(
    prisma as unknown as PrismaService,
    config,
    service,
  );
  return { service, receiver, rows, settings, allowed, createMany };
}
const body = Buffer.from(
  JSON.stringify({
    label_id: 'synthetic-order',
    status_id: 5,
    action_time: '2026-11-18T01:00:00Z',
  }),
);

describe('Carrier webhook configuration', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('persists only a verifier and activates GHTK admission immediately', async () => {
    const { service, receiver, rows, createMany } = setup();
    const result = await service.update(context, 'GHTK', base);

    expect(result).toMatchObject({
      source: 'DATABASE',
      enabled: true,
      hasToken: true,
      version: 1,
      callbackUrl: 'https://api.example.test/api/v1/webhooks/carriers/GHTK',
    });
    expect([...rows.values()].join()).not.toContain(token);
    expect([...rows.values()].join()).toContain(webhookTokenHash(token));
    expect(JSON.stringify(await service.list(context))).not.toContain(
      webhookTokenHash(token),
    );
    await expect(
      receiver.receive({
        carrierCode: 'GHTK',
        token,
        rawBody: body,
        contentType: 'application/json',
      }),
    ).resolves.toEqual({ accepted: true });
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(jest.mocked(Logger.prototype.log).mock.calls),
    ).not.toContain(token);
  });

  it('preserves an environment secret when omitted and disables it without fallback', async () => {
    const { service, receiver } = setup({ CARRIER_WEBHOOK_TOKEN_GHTK: token });
    await service.update(context, 'GHTK', withoutToken);
    await service.update(context, 'GHTK', {
      ...withoutToken,
      expectedVersion: 1,
      enabled: false,
    });

    await expect(
      receiver.receive({
        carrierCode: 'GHTK',
        token,
        rawBody: body,
        contentType: 'application/json',
      }),
    ).rejects.toMatchObject({ code: 'TRACKING.WEBHOOK_NOT_CONFIGURED' });
  });

  it.each(['GHN', 'VIETTEL_POST'] as const)(
    'uses saved authentication for %s with its existing payload protocol',
    async (carrierCode) => {
      const { service, receiver, createMany } = setup();
      await service.update(context, carrierCode, base);
      const rawBody = Buffer.from(
        JSON.stringify(
          carrierCode === 'GHN'
            ? {
                Type: 'switch_status',
                Status: 'delivered',
                OrderCode: 'synthetic-ghn-order',
                Time: '2026-11-18T01:00:00Z',
              }
            : {
                TOKEN: token,
                DATA: {
                  ORDER_NUMBER: 'synthetic-vtp-order',
                  ORDER_STATUS: 501,
                  ORDER_STATUSDATE: '2026-11-18T01:00:00Z',
                },
              },
        ),
      );

      await expect(
        receiver.receive({
          carrierCode,
          token: carrierCode === 'GHN' ? token : undefined,
          rawBody,
          contentType: 'application/json',
        }),
      ).resolves.toEqual({ accepted: true });
      expect(createMany.mock.calls[0][0].data[0]).toMatchObject({
        carrierCode,
        mappedStatus: 'DELIVERED',
      });
    },
  );

  it('revokes the old secret immediately after rotation', async () => {
    const { service, receiver, createMany } = setup({
      CARRIER_WEBHOOK_TOKEN_GHTK: 'old-token',
    });
    await service.update(context, 'GHTK', base);

    await expect(
      receiver.receive({
        carrierCode: 'GHTK',
        token: 'old-token',
        rawBody: body,
        contentType: 'application/json',
      }),
    ).rejects.toMatchObject({ code: 'TRACKING.WEBHOOK_UNAUTHENTICATED' });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('rejects stale and concurrent first saves using the unique setting key', async () => {
    const { service, rows } = setup();
    const results = await Promise.allSettled([
      service.update(context, 'GHN', base),
      service.update(context, 'GHN', {
        ...base,
        token: 'different-synthetic-secret-01234567890',
      }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.find((result) => result.status === 'rejected'),
    ).toMatchObject({ reason: { code: 'TRACKING.WEBHOOK_SETTINGS_STALE' } });
    expect(rows.size).toBe(1);
    await expect(service.update(context, 'GHN', base)).rejects.toMatchObject({
      code: 'TRACKING.WEBHOOK_SETTINGS_STALE',
    });
  });

  it('rechecks revoked Admin grants before reading or changing settings', async () => {
    const { service, settings, allowed } = setup();
    allowed.mockResolvedValue([{ allowed: false }]);

    await expect(service.list(context)).rejects.toMatchObject({
      code: 'TRACKING.WEBHOOK_FORBIDDEN',
    });
    await expect(service.update(context, 'GHN', base)).rejects.toMatchObject({
      code: 'TRACKING.WEBHOOK_FORBIDDEN',
    });
    expect(settings.findMany).not.toHaveBeenCalled();
    expect(settings.createMany).not.toHaveBeenCalled();
  });

  it('separates deployment environments and carriers', async () => {
    const { service, rows } = setup({ CARRIER_ENVIRONMENT: 'PRODUCTION' });
    rows.set(
      'CARRIER_WEBHOOK:SANDBOX:GHN',
      JSON.stringify({
        enabled: true,
        tokenHash: webhookTokenHash(token),
        version: 1,
        publicBaseUrl: base.publicBaseUrl,
      }),
    );

    expect(await service.authentication('GHN')).toEqual({
      enabled: false,
      tokenHash: null,
    });
    await service.update(context, 'GHTK', base);
    expect(await service.authentication('GHN')).toEqual({
      enabled: false,
      tokenHash: null,
    });
    expect(rows.has('CARRIER_WEBHOOK:PRODUCTION:GHTK')).toBe(true);
  });

  it.each([
    'http://api.example.test',
    'https://api.example.test/api',
    'https://user:secret@api.example.test',
    'https://api.example.test?hash=secret',
    'https://localhost',
  ])('rejects invalid production public origin %s', async (publicBaseUrl) => {
    const { service, settings } = setup({ CARRIER_ENVIRONMENT: 'PRODUCTION' });
    await expect(
      service.update(context, 'GHN', { ...base, publicBaseUrl }),
    ).rejects.toMatchObject({ code: 'TRACKING.WEBHOOK_PUBLIC_URL_INVALID' });
    expect(settings.createMany).not.toHaveBeenCalled();
  });

  it('fails closed for corrupt persisted configuration and never falls back to the old environment secret', async () => {
    const { service, rows } = setup({ CARRIER_WEBHOOK_TOKEN_GHN: token });
    rows.set('CARRIER_WEBHOOK:SANDBOX:GHN', 'corrupt');
    await expect(service.authentication('GHN')).rejects.toMatchObject({
      code: 'TRACKING.WEBHOOK_SETTINGS_INVALID',
    });
  });

  it('accepts a valid environment token when the public base URL is misconfigured', async () => {
    const { receiver, createMany } = setup({
      CARRIER_WEBHOOK_TOKEN_GHTK: token,
      CARRIER_WEBHOOK_PUBLIC_BASE_URL: 'https://api.example.test/api',
    });

    await expect(
      receiver.receive({
        carrierCode: 'GHTK',
        token,
        rawBody: body,
        contentType: 'application/json',
      }),
    ).resolves.toEqual({ accepted: true });
    expect(createMany).toHaveBeenCalledTimes(1);
  });

  it('requires a secret when enabling an unconfigured carrier', async () => {
    const { service, settings } = setup();
    await expect(
      service.update(context, 'GHN', withoutToken),
    ).rejects.toMatchObject({ code: 'TRACKING.WEBHOOK_TOKEN_REQUIRED' });
    expect(settings.createMany).not.toHaveBeenCalled();
  });
});
