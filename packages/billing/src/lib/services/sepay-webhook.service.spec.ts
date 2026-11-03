import { createHmac } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';

import { SepayWebhookService } from './sepay-webhook.service';

const secret = 'synthetic-sepay-webhook-secret-32-bytes';
const account = '0123456789';

function transfer(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: 92704,
      gateway: 'TestBank',
      transactionDate: '2026-10-19 09:00:00',
      accountNumber: account,
      code: null,
      content: 'ORCA INV 0001',
      transferType: 'in',
      transferAmount: 2000000,
      referenceCode: 'FT26292',
      ...overrides,
    }),
  );
}
function sign(
  body: Uint8Array,
  seconds = Math.floor(Date.now() / 1000),
): { signature: string; timestamp: string } {
  const digest = createHmac('sha256', secret)
    .update(`${seconds}.`)
    .update(body)
    .digest('hex');
  return { signature: `sha256=${digest}`, timestamp: String(seconds) };
}

describe('SepayWebhookService.receive', () => {
  const createMany = jest.fn();
  const findUnique = jest.fn();
  const queryRaw = jest.fn();
  let service: SepayWebhookService;

  beforeEach(() => {
    jest.resetAllMocks();
    createMany.mockResolvedValue({ count: 1 });
    queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ status: 'UNMATCHED' }]);
    const tx = {
      $queryRaw: queryRaw,
      paymentNotification: { createMany, findUnique },
    };
    const prisma = {
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
    } as unknown as PrismaService;
    service = new SepayWebhookService(
      prisma,
      new ConfigService({
        SEPAY_WEBHOOK_SECRET: secret,
        SEPAY_ACCOUNT_NUMBER: account,
      }),
    );
    findUnique.mockImplementation(async () => {
      const row = createMany.mock.calls[0]?.[0]?.data?.[0];
      return { id: 'notification-id', payloadHash: row?.payloadHash };
    });
  });

  it('records a signed inbound transfer as verified evidence without a payment transaction', async () => {
    const body = transfer();

    await expect(
      service.receive({ rawBody: body, ...sign(body) }),
    ).resolves.toEqual({
      accepted: true,
      recorded: true,
      match: 'UNMATCHED',
    });

    const row = createMany.mock.calls[0]?.[0];
    expect(row.skipDuplicates).toBe(true);
    expect(row.data[0]).toMatchObject({
      provider: 'SEPAY',
      merchantRef: account,
      externalNotificationRef: '92704',
      authenticated: true,
      processingState: 'VERIFIED',
    });
    expect(row.data[0].paymentTransactionId).toBeUndefined();
    expect(row.data[0].maskedPayload).toMatchObject({
      amountVnd: '2000000',
      accountNumberLast4: '6789',
    });
    expect(JSON.stringify(row.data[0].maskedPayload)).not.toContain(account);
  });

  it.each([
    [
      'a wrong secret',
      (b: Buffer) => ({ ...sign(b), signature: `sha256=${'0'.repeat(64)}` }),
    ],
    [
      'a malformed signature',
      (b: Buffer) => ({ ...sign(b), signature: 'nope' }),
    ],
    [
      'a missing timestamp',
      (b: Buffer) => ({ signature: sign(b).signature, timestamp: undefined }),
    ],
    [
      'a body changed after signing',
      (b: Buffer) => sign(Buffer.concat([b, Buffer.from(' ')])),
    ],
  ])(
    'rejects with SEPAY_WEBHOOK_UNAUTHENTICATED for %s before any database work',
    async (_name, headers) => {
      const body = transfer();

      await expect(
        service.receive({ rawBody: body, ...headers(body) }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.SEPAY_WEBHOOK_UNAUTHENTICATED',
      });

      expect(createMany).not.toHaveBeenCalled();
      expect(queryRaw).not.toHaveBeenCalled();
    },
  );

  it('rejects a correctly signed callback outside the replay window', async () => {
    const body = transfer();
    const stale = sign(body, Math.floor(Date.now() / 1000) - 301);

    await expect(
      service.receive({ rawBody: body, ...stale }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SEPAY_WEBHOOK_REPLAY_WINDOW' });

    expect(createMany).not.toHaveBeenCalled();
  });

  it('rejects an empty body as unauthenticated', async () => {
    await expect(
      service.receive({
        rawBody: undefined,
        signature: undefined,
        timestamp: undefined,
      }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SEPAY_WEBHOOK_UNAUTHENTICATED',
    });
  });

  it.each([
    ['a non-integer amount', { transferAmount: 1000.5 }],
    ['a zero amount', { transferAmount: 0 }],
    ['an unknown direction', { transferType: 'sideways' }],
    ['a missing id', { id: undefined }],
  ])('rejects a signed payload with %s as invalid', async (_name, patch) => {
    const body = transfer(patch);

    await expect(
      service.receive({ rawBody: body, ...sign(body) }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SEPAY_WEBHOOK_PAYLOAD_INVALID',
    });

    expect(createMany).not.toHaveBeenCalled();
  });

  it.each([
    ['an outgoing transfer', { transferType: 'out' }],
    ['another account', { accountNumber: '9999999999' }],
  ])('acknowledges %s without recording it', async (_name, patch) => {
    const body = transfer(patch);

    await expect(
      service.receive({ rawBody: body, ...sign(body) }),
    ).resolves.toEqual({
      accepted: true,
      recorded: false,
      match: null,
    });

    expect(createMany).not.toHaveBeenCalled();
  });

  it('rejects with SEPAY_WEBHOOK_REPLAY_CONFLICT when the same id arrives with different content', async () => {
    const body = transfer({ transferAmount: 5 });
    findUnique.mockResolvedValue({ id: 'n', payloadHash: 'different' });

    await expect(
      service.receive({ rawBody: body, ...sign(body) }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SEPAY_WEBHOOK_REPLAY_CONFLICT',
    });
  });

  it('reports POSTED when the SQL matcher posts the receipt, passing the stored evidence id', async () => {
    const body = transfer({ content: 'ORCA ONB-1' });
    queryRaw.mockReset();
    queryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ status: 'POSTED' }]);

    await expect(
      service.receive({ rawBody: body, ...sign(body) }),
    ).resolves.toMatchObject({ recorded: true, match: 'POSTED' });

    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(queryRaw.mock.calls[1]?.[1]).toBe('notification-id');
  });

  it('rejects with SEPAY_WEBHOOK_MATCH_FAILED when the matcher returns an unknown status', async () => {
    const body = transfer();
    queryRaw.mockReset();
    queryRaw.mockResolvedValueOnce([]).mockResolvedValue([]);

    await expect(
      service.receive({ rawBody: body, ...sign(body) }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SEPAY_WEBHOOK_MATCH_FAILED' });
  });

  it('fails closed when the endpoint is not configured', async () => {
    const unconfigured = new SepayWebhookService(
      {} as PrismaService,
      { get: jest.fn(() => undefined) } as unknown as ConfigService,
    );
    const body = transfer();

    await expect(
      unconfigured.receive({ rawBody: body, ...sign(body) }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SEPAY_WEBHOOK_NOT_CONFIGURED',
    });
  });
});
