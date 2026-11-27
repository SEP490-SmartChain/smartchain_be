import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import type { PrismaService } from '@orca/db';
import { AuthGuard, IamService } from '@orca/iam';
import {
  AsnReceiptNotificationEdgeService,
  type ReceiptNotificationService,
} from '@orca/inventory';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { AsnReceiptNotificationEdgeController } from './asn-receipt-notification-edge.controller';

const id = '00000000-0000-4000-8000-000000000001';
const tenantId = '00000000-0000-4000-8000-000000000002';
const ownerId = '00000000-0000-4000-8000-000000000003';
const key = 'synthetic-wf05-http-test-integration-key';
const eligibleFrom = '2026-11-26T00:00:00Z';

describe('WF-05 integration HTTP boundary', () => {
  let app: INestApplication;
  let url: string;
  let now = Date.parse(eligibleFrom);
  const query = jest.fn();
  const iam = { authenticate: jest.fn() };
  const db = {
    withSystemJobContext: jest.fn((_job, _action, read) =>
      read({ $queryRaw: query }),
    ),
  };
  const notices = { claim: jest.fn(), outcome: jest.fn() };
  const edge = new AsnReceiptNotificationEdgeService(
    db as unknown as PrismaService,
    notices as unknown as ReceiptNotificationService,
    {
      accessKey: key,
      ticketKey: 'synthetic-wf05-http-test-separate-ticket-key',
      eligibleFrom,
      allowedTenantId: tenantId,
    },
    () => now,
  );

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AsnReceiptNotificationEdgeController],
      providers: [
        { provide: AsnReceiptNotificationEdgeService, useValue: edge },
        { provide: IamService, useValue: iam },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/asn-notification-edge`;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    now = Date.parse(eligibleFrom);
    query.mockResolvedValue([
      { id, tenantId, sellerUserId: ownerId, createdAt: eligibleFrom },
    ]);
  });

  afterAll(async () => app.close());

  function post(route: string, body: object, credential = key) {
    return fetch(`${url}/${route}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${credential}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  }

  async function issueTicket(): Promise<string> {
    const response = await post('poll', {});
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const { data } = (await response.json()) as {
      data: { items: { ticket: string }[] };
    };
    expect(data).toEqual({
      items: [{ ticket: expect.any(String) }],
      nextCursor: null,
    });
    const ticket = data.items[0]?.ticket;
    if (!ticket) throw new Error('Expected an issued ticket');
    return ticket;
  }

  it('requires the dedicated integration credential without consulting IAM', async () => {
    for (const credential of ['', 'synthetic-wrong-key-long-enough-rejected']) {
      const response = await post('poll', {}, credential);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        success: false,
        error: { code: 'RECEIPT_NOTIFICATION.EDGE_UNAUTHENTICATED' },
      });
    }
    expect(iam.authenticate).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('projects the recipient once, then uses the signed scope for exact outcome', async () => {
    const ticket = await issueTicket();
    const payload = { asnCode: 'SYNTHETIC-ASN', receivedQty: 10 };
    notices.claim
      .mockResolvedValueOnce({
        shouldSend: true,
        recipient: 'owner@example.test',
        payload,
        claimRef: id,
      })
      .mockResolvedValueOnce({ shouldSend: false });
    notices.outcome.mockResolvedValue({ status: 'DELIVERED' });
    const claim = await post('claim', { ticket, claimRef: id });
    expect(claim.status).toBe(200);
    expect(await claim.json()).toMatchObject({
      data: {
        shouldSend: true,
        notice: { recipient: 'owner@example.test', payload },
      },
    });
    expect(notices.claim).toHaveBeenCalledWith(
      id,
      { claimRef: id },
      {
        actorScope: 'TENANT',
        tenantId,
        sellerUserId: ownerId,
        action: 'asn_notification.update',
      },
      eligibleFrom,
    );
    const replay = await post('claim', { ticket, claimRef: id });
    expect(await replay.json()).toMatchObject({ data: { shouldSend: false } });
    const delivered = await post('outcome', {
      ticket,
      claimRef: id,
      status: 'DELIVERED',
    });
    expect(await delivered.json()).toMatchObject({
      data: { status: 'DELIVERED' },
    });
  });

  it('rejects overrides, invalid cursor, altered and expired tickets', async () => {
    const ticket = await issueTicket();
    expect(
      (await post('claim', { ticket, claimRef: id, tenantId })).status,
    ).toBe(400);
    expect(
      (
        await post('poll', {
          cursor: { id, createdAt: '2026-02-30T12:00:00Z' },
        })
      ).status,
    ).toBe(400);
    expect(
      (await post('claim', { ticket: ticket + 'x', claimRef: id })).status,
    ).toBe(401);
    now += 15 * 60_000;
    expect((await post('claim', { ticket, claimRef: id })).status).toBe(401);
    expect(notices.claim).not.toHaveBeenCalled();
  });
});
