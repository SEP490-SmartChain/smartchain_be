import 'reflect-metadata';

import { ApplicationError } from '@orca/shared';

import { CarrierWebhookService } from './carrier-webhook.service';

function setup(
  tokens: Record<string, string> = {
    CARRIER_WEBHOOK_TOKEN_GHTK: 'tok',
    CARRIER_WEBHOOK_TOKEN_GHN: 'tok',
  },
) {
  const createMany = jest.fn().mockResolvedValue({ count: 1 });
  const queryRaw = jest.fn().mockResolvedValue([]);
  const tx = { $queryRaw: queryRaw, carrierWebhookReceipt: { createMany } };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const config = { get: (key: string) => tokens[key] };
  const service = new CarrierWebhookService(prisma as never, config as never);
  return { service, prisma, createMany, queryRaw };
}

const ghtkBody = Buffer.from(
  JSON.stringify({
    label_id: 'S1.A1.1',
    partner_id: 'orca-1',
    status_id: 5,
    action_time: '2026-07-15T04:49:47Z',
  }),
);

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApplicationError) return error.code;
    throw error;
  }
  return 'OK';
}

describe('CarrierWebhookService', () => {
  it('records a normalised event after authentication', async () => {
    const { service, createMany } = setup();
    await expect(
      service.receive({
        carrierCode: 'ghtk',
        token: 'tok',
        rawBody: ghtkBody,
        contentType: 'application/json',
      }),
    ).resolves.toEqual({ accepted: true });
    const row = createMany.mock.calls[0][0].data[0];
    expect(row).toMatchObject({
      carrierCode: 'GHTK',
      trackingNumber: 'S1.A1.1',
      rawCode: '5',
      mappingKind: 'STATUS',
      mappedStatus: 'DELIVERED',
    });
    expect(row.dedupeKey).toMatch(/^[0-9a-f]{64}$/);
    expect(createMany.mock.calls[0][0].skipDuplicates).toBe(true);
  });

  it('rejects bad or missing tokens before touching the body or database', async () => {
    const { service, prisma } = setup();
    expect(
      await code(
        service.receive({
          carrierCode: 'GHTK',
          token: 'nope',
          rawBody: ghtkBody,
          contentType: undefined,
        }),
      ),
    ).toBe('TRACKING.WEBHOOK_UNAUTHENTICATED');
    expect(
      await code(
        service.receive({
          carrierCode: 'GHTK',
          token: undefined,
          rawBody: ghtkBody,
          contentType: undefined,
        }),
      ),
    ).toBe('TRACKING.WEBHOOK_UNAUTHENTICATED');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('fails closed when the carrier secret is not configured or the carrier is unknown', async () => {
    const { service } = setup({});
    expect(
      await code(
        service.receive({
          carrierCode: 'GHN',
          token: 'x',
          rawBody: ghtkBody,
          contentType: undefined,
        }),
      ),
    ).toBe('TRACKING.WEBHOOK_NOT_CONFIGURED');
    expect(
      await code(
        service.receive({
          carrierCode: 'VTP',
          token: 'x',
          rawBody: ghtkBody,
          contentType: undefined,
        }),
      ),
    ).toBe('TRACKING.CARRIER_UNSUPPORTED');
  });

  it('rejects empty, oversized and malformed bodies', async () => {
    const { service } = setup();
    const base = {
      carrierCode: 'GHTK',
      token: 'tok',
      contentType: 'application/json',
    };
    expect(await code(service.receive({ ...base, rawBody: undefined }))).toBe(
      'TRACKING.WEBHOOK_PAYLOAD_INVALID',
    );
    expect(
      await code(
        service.receive({ ...base, rawBody: Buffer.alloc(64 * 1024 + 1, 97) }),
      ),
    ).toBe('TRACKING.WEBHOOK_PAYLOAD_INVALID');
    expect(
      await code(service.receive({ ...base, rawBody: Buffer.from('{oops') })),
    ).toBe('TRACKING.WEBHOOK_PAYLOAD_INVALID');
    expect(
      await code(
        service.receive({ ...base, rawBody: Buffer.from('{"status_id":5}') }),
      ),
    ).toBe('TRACKING.WEBHOOK_PAYLOAD_INVALID');
  });

  it('accepts form-encoded GHTK bodies and acknowledges non-status GHN callbacks without storing', async () => {
    const { service, createMany } = setup();
    const form = Buffer.from(
      'label_id=S1&partner_id=p&status_id=3&action_time=2026-07-15T04%3A49%3A47Z',
    );
    await service.receive({
      carrierCode: 'GHTK',
      token: 'tok',
      rawBody: form,
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(createMany.mock.calls[0][0].data[0]).toMatchObject({
      mappedStatus: 'PICKED_UP',
    });
    createMany.mockClear();
    const ghnCod = Buffer.from(
      JSON.stringify({
        Type: 'update_cod',
        OrderCode: 'X',
        Time: '2026-07-15T04:49:47Z',
      }),
    );
    await expect(
      service.receive({
        carrierCode: 'GHN',
        token: 'tok',
        rawBody: ghnCod,
        contentType: 'application/json',
      }),
    ).resolves.toEqual({ accepted: true });
    expect(createMany).not.toHaveBeenCalled();
  });

  it('sets only the carrier-webhook admission scope inside the transaction', async () => {
    const { service, queryRaw } = setup();
    await service.receive({
      carrierCode: 'GHTK',
      token: 'tok',
      rawBody: ghtkBody,
      contentType: 'application/json',
    });
    const sql = (queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain("'CARRIER_WEBHOOK'");
    expect(sql).toContain('carrier_webhook.create');
    expect(sql).toContain("set_config('app.current_tenant','',true)");
  });
});
