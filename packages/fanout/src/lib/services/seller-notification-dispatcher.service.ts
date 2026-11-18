import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { isEventUuid } from '@orca/shared';

const PATHS = {
  BILLING: 'orca-wf11-notice-push',
  ORDERS: 'orca-wf13-notice-push',
} as const;
type Family = keyof typeof PATHS;
const INTERVAL_MS = 30_000;

function origin(
  value: string | undefined,
  production: boolean,
): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (
    (url.protocol !== 'https:' && (production || url.protocol !== 'http:')) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error('SELLER_NOTIFICATION.INVALID_DISPATCH_ORIGIN');
  return url.origin;
}

@Injectable()
export class SellerNotificationDispatcherService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(
    SellerNotificationDispatcherService.name,
  );
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private readonly cursors: Partial<Record<Family, string>> = {};

  constructor(private readonly config: ConfigService) {}

  onApplicationBootstrap(): void {
    const production = this.config.get<string>('NODE_ENV') === 'production';
    const n8nOrigin = this.config.get<string>(
      'ORCA_SELLER_NOTIFICATION_N8N_ORIGIN',
    );
    if (!n8nOrigin) return;
    const key = this.config.get<string>('ORCA_SELLER_NOTIFICATION_EDGE_KEY');
    try {
      const n8n = origin(n8nOrigin, production);
      const api = origin(
        this.config.get<string>('ORCA_SELLER_NOTIFICATION_API_ORIGIN'),
        production,
      );
      if (!n8n || !api || !key || key.length < 32 || key.length > 256) {
        throw new Error('SELLER_NOTIFICATION.DISPATCH_CONFIG_REQUIRED');
      }
      this.timer = setInterval(
        () => void this.tick(api, n8n, key),
        INTERVAL_MS,
      );
      this.timer.unref();
    } catch {
      this.logger.error({
        code: 'SELLER_NOTIFICATION.DISPATCH_CONFIG_INVALID',
      });
    }
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  private async tick(api: string, n8n: string, key: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await Promise.allSettled([
        this.dispatch('BILLING', api, n8n, key),
        this.dispatch('ORDERS', api, n8n, key),
      ]).then((results) => {
        for (const [index, result] of results.entries()) {
          if (result.status === 'rejected')
            this.logger.warn({
              code: 'SELLER_NOTIFICATION.DISPATCH_RETRY',
              family: index === 0 ? 'BILLING' : 'ORDERS',
            });
        }
      });
    } finally {
      this.running = false;
    }
  }

  private async dispatch(
    family: Family,
    api: string,
    n8n: string,
    key: string,
  ): Promise<void> {
    const poll = await this.post(
      `${api}/api/v1/seller-notification-edge/poll`,
      key,
      {
        family,
        cursor: this.cursors[family],
      },
    );
    const reply = (await poll.json()) as {
      success?: boolean;
      data?: { items?: unknown[]; nextCursor?: string | null };
    };
    if (
      reply.success !== true ||
      !Array.isArray(reply.data?.items) ||
      reply.data.items.length > 20 ||
      (reply.data.nextCursor !== null && !isEventUuid(reply.data.nextCursor))
    )
      throw new Error('SELLER_NOTIFICATION.INVALID_DISPATCH_PAGE');

    if (reply.data.items.length) {
      const webhook = await this.post(`${n8n}/webhook/${PATHS[family]}`, key, {
        items: reply.data.items,
      });
      await webhook.body?.cancel();
    }
    if (reply.data.nextCursor) this.cursors[family] = reply.data.nextCursor;
    else delete this.cursors[family];
  }

  private async post(
    url: string,
    key: string,
    body: object,
  ): Promise<Response> {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('SELLER_NOTIFICATION.DISPATCH_HTTP_FAILED');
    }
    return response;
  }
}
