import { ConfigService } from '@nestjs/config';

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
    } finally {
      service.onApplicationShutdown();
    }
  });
});
