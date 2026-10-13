import { createHmac } from 'node:crypto';

import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@smartchain/db';

import { SignNowPort } from '../ports/signnow.port';
import { SignNowWebhookService } from './signnow-webhook.service';

const secret = 'synthetic-signnow-webhook-secret-32-bytes';
const bytes = () =>
  Buffer.from(
    JSON.stringify({
      meta: {
        event: 'document.complete',
        timestamp: 1791800000,
        access_token: 'must-not-be-persisted',
        initiator_id: 'b'.repeat(40),
        environment: 'https://attacker.example',
      },
      content: {
        document_id: 'a'.repeat(40),
        tenant_id: 'forged-seller',
        payment_status: 'PAID',
      },
    }),
  );
const signature = (body: Uint8Array) =>
  createHmac('sha256', secret).update(body).digest('base64');

describe('signNow HMAC admission', () => {
  const findUnique = jest.fn();
  const createMany = jest.fn();
  const queryRaw = jest.fn();
  const transaction = jest.fn();
  let service: SignNowWebhookService;
  beforeEach(() => {
    jest.resetAllMocks();
    findUnique.mockResolvedValue(null);
    createMany.mockResolvedValue({ count: 1 });
    queryRaw.mockResolvedValue([]);
    const tx = {
      $queryRaw: queryRaw,
      signNowEventReceipt: { findUnique, createMany },
    };
    transaction.mockImplementation(
      async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    );
    service = new SignNowWebhookService(
      { $transaction: transaction } as unknown as PrismaService,
      new ConfigService({ SIGNNOW_WEBHOOK_SECRET: secret }),
      { environment: () => 'https://api-eval.signnow.com' } as SignNowPort,
    );
  });
  it('verifies raw bytes before any database operation', async () => {
    const raw = bytes();
    await expect(service.receive(raw, signature(raw))).resolves.toEqual({
      accepted: true,
    });
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const admissionValues = queryRaw.mock.calls[0]?.slice(1);
    expect(admissionValues).toContain('https://api-eval.signnow.com');
    expect(admissionValues).not.toContain('forged-seller');
  });
  it.each([undefined, 'bad', 'a'.repeat(64)])(
    'rejects missing/hex/invalid signatures before persistence (%s)',
    async (header) => {
      await expect(service.receive(bytes(), header)).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_WEBHOOK_UNAUTHENTICATED',
      });
      expect(transaction).not.toHaveBeenCalled();
    },
  );
  it('rejects a payload changed after the provider signed it', async () => {
    const original = bytes();
    const modified = Buffer.from(`${original.toString()} `);
    await expect(
      service.receive(modified, signature(original)),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_WEBHOOK_UNAUTHENTICATED',
    });
    expect(transaction).not.toHaveBeenCalled();
  });
  it('persists only masked provider references, never tokens or client payment/tenant fields', async () => {
    const raw = bytes();
    await service.receive(raw, signature(raw));
    const stored = JSON.stringify(createMany.mock.calls[0]?.[0]);
    expect(stored).not.toContain('must-not-be-persisted');
    expect(stored).not.toContain('forged-seller');
    expect(stored).not.toContain('PAID');
    expect(stored).not.toContain('attacker.example');
    expect(stored).toContain('https://api-eval.signnow.com');
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });
  it('rejects authenticated but malformed document IDs', async () => {
    const raw = Buffer.from(
      JSON.stringify({
        meta: { event: 'document.complete', timestamp: 1791800000 },
        content: { document_id: '../foreign' },
      }),
    );
    await expect(service.receive(raw, signature(raw))).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_WEBHOOK_PAYLOAD_INVALID',
    });
    expect(transaction).not.toHaveBeenCalled();
  });
  it('acknowledges unhandled authenticated events without business effects', async () => {
    const raw = Buffer.from(
      JSON.stringify({
        meta: { event: 'document.open', timestamp: 1791800000 },
        content: { document_id: 'a'.repeat(40) },
      }),
    );
    await expect(service.receive(raw, signature(raw))).resolves.toEqual({
      accepted: true,
    });
    expect(transaction).not.toHaveBeenCalled();
  });
});
