import 'reflect-metadata';
import { createHmac } from 'node:crypto';

import type { WebhookEndpoint } from '@prisma/client';

import { ApplicationError } from '@smartchain/shared';

import { StructuredAuditLogger } from '../audit/structured-audit.logger';
import { WebhookEndpointRepository } from '../repositories/webhook-endpoint.repository';
import { WEBHOOK_SECRET_HEADER } from '../webhooks/webhook-secret-crypto';
import * as urlGuard from '../webhooks/webhook-url-guard';
import { WebhookEndpointService } from './webhook-endpoint.service';

jest.mock('../webhooks/webhook-url-guard', () => {
  const actual = jest.requireActual('../webhooks/webhook-url-guard');
  return {
    ...actual,
    assertSafeWebhookUrl: jest.fn().mockResolvedValue(undefined),
  };
});

const TENANT_ID = 'f8ad5540-400f-4110-829d-cbf8085ef7d4';
const WEBHOOK_ID = 'b4e87534-331f-4234-a3ab-0fe18c41072c';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const PLAIN_SECRET = 'whsec_abcdefghijklmnopqrstuvwxyz012345';

function makeEntity(overrides: Partial<WebhookEndpoint> = {}): WebhookEndpoint {
  return {
    id: WEBHOOK_ID,
    tenantId: TENANT_ID,
    url: 'https://erp.example.com/hooks',
    secret: 'placeholder',
    eventTypes: ['order.ingested'],
    isActive: true,
    status: 'UNVERIFIED',
    lastPingAt: null,
    lastPingMessage: null,
    createdAt: new Date('2026-09-12T00:00:00Z'),
    updatedAt: new Date('2026-09-12T00:00:00Z'),
    deletedAt: null,
    ...overrides,
  };
}

describe('WebhookEndpointService', () => {
  let repository: jest.Mocked<WebhookEndpointRepository>;
  let audit: jest.Mocked<Pick<StructuredAuditLogger, 'record'>>;
  let service: WebhookEndpointService;

  beforeAll(() => {
    process.env.CREDENTIAL_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  });

  beforeEach(() => {
    repository = {
      create: jest.fn(),
      findAll: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      countActive: jest.fn(),
    };
    audit = { record: jest.fn() };
    service = new WebhookEndpointService(
      repository,
      audit as unknown as StructuredAuditLogger,
    );
    jest.mocked(urlGuard.assertSafeWebhookUrl).mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.mocked(urlGuard.assertSafeWebhookUrl).mockResolvedValue(undefined);
  });

  it('encrypts the secret at rest and returns the plaintext once on create', async () => {
    repository.create.mockImplementation(async (_tenantId, data) =>
      makeEntity({ secret: data.secret }),
    );

    const result = await service.create(
      TENANT_ID,
      {
        url: 'https://erp.example.com/hooks',
        eventTypes: ['order.ingested'],
        secret: PLAIN_SECRET,
      },
      USER_ID,
    );

    const stored = repository.create.mock.calls[0]?.[1].secret ?? '';
    expect(stored).not.toBe(PLAIN_SECRET);
    expect(stored).toContain('"alg":"aes-256-gcm"');
    expect(result.secret).toBe(PLAIN_SECRET);
    expect(result.maskedSecret.endsWith(PLAIN_SECRET.slice(-4))).toBe(true);
    expect(result.status).toBe('UNVERIFIED');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'webhook.created',
        tenantId: TENANT_ID,
        userId: USER_ID,
        entityId: WEBHOOK_ID,
      }),
    );
  });

  it('does not reveal the plaintext secret on GET', async () => {
    repository.create.mockImplementation(async (_tenantId, data) =>
      makeEntity({ secret: data.secret }),
    );
    const created = await service.create(TENANT_ID, {
      url: 'https://erp.example.com/hooks',
      eventTypes: ['order.ingested'],
      secret: PLAIN_SECRET,
    });
    repository.findById.mockResolvedValue(
      makeEntity({ secret: repository.create.mock.calls[0]?.[1].secret ?? '' }),
    );

    const fetched = await service.findById(TENANT_ID, WEBHOOK_ID);
    expect(fetched.secret).toBeUndefined();
    expect(JSON.stringify(fetched)).not.toContain(PLAIN_SECRET);
    expect(created.secret).toBe(PLAIN_SECRET);
  });

  it('returns a new plaintext secret once on rotate', async () => {
    repository.findById.mockResolvedValue(makeEntity({ secret: 'legacy' }));
    repository.update.mockImplementation(async (_tenantId, _id, data) =>
      makeEntity({ secret: data.secret ?? 'x' }),
    );

    const rotated = await service.rotateSecret(TENANT_ID, WEBHOOK_ID, USER_ID);
    expect(rotated.secret).toMatch(/^whsec_/);
    expect(repository.update.mock.calls[0]?.[2].secret).toContain(
      'aes-256-gcm',
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'webhook.secret_rotated' }),
    );
  });

  it('records structured audit on delete', async () => {
    repository.findById.mockResolvedValue(makeEntity());
    repository.delete.mockResolvedValue(true);
    await service.delete(TENANT_ID, WEBHOOK_ID, USER_ID);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'webhook.deleted',
        entityId: WEBHOOK_ID,
        userId: USER_ID,
      }),
    );
  });

  it('signs the raw body with X-SmartChain-Signature and decrypts the stored secret', async () => {
    const { encryptSecret } = await import('../webhooks/webhook-secret-crypto');
    const stored = encryptSecret(PLAIN_SECRET);
    repository.findById.mockResolvedValue(makeEntity({ secret: stored }));
    repository.update.mockResolvedValue(
      makeEntity({ secret: stored, status: 'HEALTHY' }),
    );

    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      type: 'basic',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await service.testPing(TENANT_ID, WEBHOOK_ID);
    expect(result.success).toBe(true);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const rawBody = String(init.body);
    const expected = `sha256=${createHmac('sha256', PLAIN_SECRET)
      .update(rawBody, 'utf8')
      .digest('hex')}`;
    const headers = init.headers as Record<string, string>;
    expect(headers[WEBHOOK_SECRET_HEADER]).toBe(expected);
    expect(headers['X-Webhook-Signature']).toBeUndefined();
    expect(init.redirect).toBe('manual');
    expect(repository.update).toHaveBeenCalledWith(
      TENANT_ID,
      WEBHOOK_ID,
      expect.objectContaining({ status: 'HEALTHY' }),
    );
  });

  it('treats HTTP redirects as a failed ping and does not follow them', async () => {
    const { encryptSecret } = await import('../webhooks/webhook-secret-crypto');
    repository.findById.mockResolvedValue(
      makeEntity({ secret: encryptSecret(PLAIN_SECRET) }),
    );
    repository.update.mockResolvedValue(makeEntity({ status: 'FAILED' }));
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 302,
      type: 'basic',
    }) as unknown as typeof fetch;

    const result = await service.testPing(TENANT_ID, WEBHOOK_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Redirects are not allowed/);
    expect(repository.update).toHaveBeenCalledWith(
      TENANT_ID,
      WEBHOOK_ID,
      expect.objectContaining({ status: 'FAILED' }),
    );
  });

  it('sanitizes network errors and does not leak raw network exception messages', async () => {
    const { encryptSecret } = await import('../webhooks/webhook-secret-crypto');
    repository.findById.mockResolvedValue(
      makeEntity({ secret: encryptSecret(PLAIN_SECRET) }),
    );
    repository.update.mockResolvedValue(makeEntity({ status: 'FAILED' }));
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:8080'));

    const result = await service.testPing(TENANT_ID, WEBHOOK_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe(
      'Failed to establish connection to the webhook endpoint',
    );
    expect(result.error).not.toContain('ECONNREFUSED');
    expect(result.message).toBe('Failed to connect to webhook endpoint');
  });

  it('sanitizes timeout errors on ping test abort', async () => {
    const { encryptSecret } = await import('../webhooks/webhook-secret-crypto');
    repository.findById.mockResolvedValue(
      makeEntity({ secret: encryptSecret(PLAIN_SECRET) }),
    );
    repository.update.mockResolvedValue(makeEntity({ status: 'FAILED' }));
    const abortErr = new Error('The operation was aborted');
    abortErr.name = 'AbortError';
    global.fetch = jest.fn().mockRejectedValue(abortErr);

    const result = await service.testPing(TENANT_ID, WEBHOOK_ID);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Request timed out after 5 seconds');
  });

  it('throws NOT_FOUND when the webhook is missing', async () => {
    repository.findById.mockResolvedValue(null);
    await expect(
      service.findById(TENANT_ID, WEBHOOK_ID),
    ).rejects.toBeInstanceOf(ApplicationError);
  });
});
