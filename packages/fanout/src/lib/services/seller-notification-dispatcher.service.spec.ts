import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { RealtimeEventBusPort } from '@orca/shared';

import { SellerNotificationDispatcherService } from './seller-notification-dispatcher.service';

describe('SellerNotificationDispatcherService', () => {
  const key = 'synthetic-notification-edge-key-for-tests';
  const cursor = 'e5a5f801-d2aa-4b02-9f9b-c7c788a709e2';
  const api = 'https://api.example.test/api/v1/seller-notification-edge/poll';
  const webhook = 'https://n8n.example.test/webhook/orca-wf11-notice-push';

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('posts only pending pages and retries the same page after a rejected webhook', async () => {
    jest.useFakeTimers();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const ordersPage = { success: true, data: { items: [], nextCursor: null } };
    const billPage = {
      success: true,
      data: { items: [{ ticket: 'synthetic-ticket' }], nextCursor: cursor },
    };
    const config = new ConfigService({
      NODE_ENV: 'production',
      ORCA_SELLER_NOTIFICATION_API_ORIGIN: 'https://api.example.test',
      ORCA_SELLER_NOTIFICATION_N8N_ORIGIN: 'https://n8n.example.test',
      ORCA_SELLER_NOTIFICATION_EDGE_KEY: key,
    });
    const service = new SellerNotificationDispatcherService(config);
    let posts = 0;
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, init) => {
        if (url === webhook)
          return new Response(null, { status: ++posts === 1 ? 503 : 202 });
        return Response.json(
          init?.body?.toString().includes('BILLING') ? billPage : ordersPage,
        );
      });
    service.onApplicationBootstrap();
    try {
      await jest.advanceTimersByTimeAsync(90_000);
      const bills = fetchMock.mock.calls
        .filter(
          ([url, request]) =>
            url === api && request?.body?.toString().includes('BILLING'),
        )
        .map(([, request]) => JSON.parse(String(request?.body)));
      expect(bills).toEqual([
        { family: 'BILLING' },
        { family: 'BILLING' },
        { family: 'BILLING', cursor },
      ]);
      expect(
        fetchMock.mock.calls
          .filter(([url]) => url !== api)
          .map(([url, request]) => ({
            url,
            headers: request?.headers,
            body: JSON.parse(String(request?.body)),
          })),
      ).toEqual(
        Array.from({ length: 3 }, () => ({
          url: webhook,
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
          },
          body: { items: billPage.data.items },
        })),
      );
      expect(warn).toHaveBeenCalledWith({
        code: 'SELLER_NOTIFICATION.DISPATCH_RETRY',
        family: 'BILLING',
        stage: 'webhook',
        durationMs: expect.any(Number),
        statusCode: 503,
      });
    } finally {
      service.onApplicationShutdown();
    }
  });

  it('records a slow empty poll and a failed API request without forwarding either page', async () => {
    jest.useFakeTimers();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const service = new SellerNotificationDispatcherService(
      new ConfigService({
        NODE_ENV: 'production',
        ORCA_SELLER_NOTIFICATION_API_ORIGIN: 'https://api.example.test',
        ORCA_SELLER_NOTIFICATION_N8N_ORIGIN: 'https://n8n.example.test',
        ORCA_SELLER_NOTIFICATION_EDGE_KEY: key,
      }),
    );
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_url, request) => {
        if (String(request?.body).includes('BILLING'))
          return new Response(null, { status: 503 });
        await new Promise<void>((resolve) => setTimeout(resolve, 2_300));
        return Response.json({
          success: true,
          data: { items: [], nextCursor: null },
        });
      });

    service.onApplicationBootstrap();
    try {
      await jest.advanceTimersByTimeAsync(33_000);

      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([api, api]);
      expect(warn.mock.calls).toEqual([
        [
          {
            code: 'SELLER_NOTIFICATION.DISPATCH_RETRY',
            family: 'BILLING',
            stage: 'poll',
            durationMs: 0,
            statusCode: 503,
          },
        ],
        [
          {
            code: 'SELLER_NOTIFICATION.DISPATCH_SLOW',
            family: 'ORDERS',
            stage: 'poll',
            durationMs: 2_300,
            statusCode: 200,
          },
        ],
      ]);
    } finally {
      service.onApplicationShutdown();
    }
  });

  it('wakes ASN dispatch with its own key, preserves a rejected page and recovers on the timer', async () => {
    jest.useFakeTimers();
    const asnApi = 'https://api.example.test/api/v1/asn-notification-edge/poll';
    const asnWebhook =
      'https://n8n.example.test/webhook/orca-wf05-receipt-push';
    const asnCursor = { id: cursor, createdAt: '2026-11-26T12:00:00.012345Z' };
    const asnKey = 'synthetic-asn-only-key-for-worker-tests';
    const unsubscribe = jest.fn();
    const subscribe = jest.fn(
      (_topic: string, _listener: () => void) => unsubscribe,
    );
    const bus = {
      subscribeWakeup: subscribe,
    } as unknown as RealtimeEventBusPort;
    const service = new SellerNotificationDispatcherService(
      new ConfigService({
        NODE_ENV: 'production',
        ORCA_ASN_NOTIFICATION_API_ORIGIN: 'https://api.example.test',
        ORCA_ASN_NOTIFICATION_N8N_ORIGIN: 'https://n8n.example.test',
        ORCA_ASN_NOTIFICATION_EDGE_KEY: asnKey,
      }),
      bus,
    );
    let webhookPosts = 0;
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url, request) => {
        expect(request?.redirect).toBe('error');
        expect(request?.headers).toMatchObject({
          Authorization: `Bearer ${asnKey}`,
        });
        if (url === asnWebhook) {
          webhookPosts++;
          return webhookPosts === 1
            ? new Response(null, { status: 503 })
            : Response.json({ accepted: true });
        }
        expect(url).toBe(asnApi);
        const body = JSON.parse(String(request?.body));
        return Response.json({
          success: true,
          data: body.cursor
            ? { items: [], nextCursor: null }
            : { items: [{ ticket: 'test.signature' }], nextCursor: asnCursor },
        });
      });
    service.onApplicationBootstrap();
    try {
      expect(subscribe).toHaveBeenCalledWith(
        'asn_receipt_notification',
        expect.any(Function),
      );
      const wake = subscribe.mock.lastCall?.[1];
      if (!wake) throw new Error('ASN wakeup was not registered');
      wake();
      await jest.advanceTimersByTimeAsync(0);
      expect(webhookPosts).toBe(1);
      wake();
      await jest.advanceTimersByTimeAsync(0);
      expect(webhookPosts).toBe(1);
      await jest.advanceTimersByTimeAsync(60_000);
      expect(webhookPosts).toBe(2);
      expect(
        fetchMock.mock.calls
          .filter(([url]) => url === asnApi)
          .map(([, request]) => JSON.parse(String(request?.body))),
      ).toEqual([{}, {}, { cursor: asnCursor }]);
    } finally {
      service.onApplicationShutdown();
    }
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
