import {
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { isEventUuid, RealtimeEventBusPort } from '@orca/shared';

const PATHS = {
  BILLING: 'orca-wf11-notice-push',
  ORDERS: 'orca-wf13-notice-push',
} as const;
type Family = keyof typeof PATHS;
type DispatchStage = 'poll' | 'webhook';
const INTERVAL_MS = 30_000;
const SLOW_DISPATCH_STAGE_MS = 2_000;
const ASN_WEBHOOK = 'orca-wf05-receipt-push';
const MAX_BATCH = 20;

interface AsnCursor {
  readonly id: string;
  readonly createdAt: string;
}

interface AsnDispatchConfig {
  readonly api: string;
  readonly n8n: string;
  readonly key: string;
}

function origin(
  value: string | undefined,
  production: boolean,
  requireLoopback = false,
): string | undefined {
  if (!value) return undefined;
  const url = new URL(value);
  if (
    (url.protocol !== 'https:' && (production || url.protocol !== 'http:')) ||
    (requireLoopback &&
      url.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) ||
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
  private asnTimer: NodeJS.Timeout | undefined;
  private unsubscribeAsn: (() => void) | undefined;
  private asnCursor: AsnCursor | undefined;
  private isAsnRunning = false;
  private isAsnQueued = false;
  private isClosing = false;
  private asnFailures = 0;
  private asnRetryAt = 0;

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly realtime?: RealtimeEventBusPort,
  ) {}

  onApplicationBootstrap(): void {
    const production = this.config.get<string>('NODE_ENV') === 'production';
    this.startAsn(production);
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
    this.isClosing = true;
    clearInterval(this.timer);
    clearInterval(this.asnTimer);
    this.unsubscribeAsn?.();
  }

  private startAsn(production: boolean): void {
    const n8nOrigin = this.config.get<string>(
      'ORCA_ASN_NOTIFICATION_N8N_ORIGIN',
    );
    if (!n8nOrigin) return;
    try {
      const api = origin(
        this.config.get<string>('ORCA_ASN_NOTIFICATION_API_ORIGIN'),
        production,
        true,
      );
      const n8n = origin(n8nOrigin, production, true);
      const key = this.config.get<string>('ORCA_ASN_NOTIFICATION_EDGE_KEY');
      if (!api || !n8n || !key || !/^\S{32,256}$/.test(key)) {
        throw new Error('RECEIPT_NOTIFICATION.EDGE_DISPATCH_CONFIG_REQUIRED');
      }
      const dispatch = () => void this.tickAsn({ api, n8n, key });
      this.unsubscribeAsn = this.realtime?.subscribeWakeup(
        'asn_receipt_notification',
        dispatch,
      );
      this.asnTimer = setInterval(dispatch, INTERVAL_MS);
      this.asnTimer.unref();
    } catch {
      this.logger.error({
        code: 'RECEIPT_NOTIFICATION.EDGE_DISPATCH_CONFIG_INVALID',
      });
    }
  }

  private async tickAsn(config: AsnDispatchConfig): Promise<void> {
    if (this.isClosing || Date.now() < this.asnRetryAt) return;
    if (this.isAsnRunning) {
      this.isAsnQueued = true;
      return;
    }
    this.isAsnRunning = true;
    try {
      await this.dispatchAsn(config);
      this.asnFailures = 0;
      this.asnRetryAt = 0;
    } catch {
      const backoffMs = 1000 * 2 ** Math.min(this.asnFailures++, 8);
      this.asnRetryAt = Date.now() + backoffMs;
      this.logger.warn({
        code: 'RECEIPT_NOTIFICATION.EDGE_DISPATCH_RETRY',
        backoffMs,
      });
    } finally {
      this.isAsnRunning = false;
      if (this.isAsnQueued) {
        this.isAsnQueued = false;
        void this.tickAsn(config);
      }
    }
  }

  private async dispatchAsn({
    api,
    n8n,
    key,
  }: AsnDispatchConfig): Promise<void> {
    const poll = await this.post(
      `${api}/api/v1/asn-notification-edge/poll`,
      key,
      {
        cursor: this.asnCursor,
      },
    );
    const reply = (await poll.json()) as {
      success?: boolean;
      data?: { items?: { ticket?: string }[]; nextCursor?: AsnCursor | null };
    };
    const items = reply.data?.items;
    const nextCursor = reply.data?.nextCursor;
    if (
      reply.success !== true ||
      !Array.isArray(items) ||
      items.length > MAX_BATCH ||
      items.some(
        (item) =>
          typeof item?.ticket !== 'string' ||
          item.ticket.length < 1 ||
          item.ticket.length > 1024,
      ) ||
      (nextCursor !== null &&
        (!isEventUuid(nextCursor?.id) ||
          typeof nextCursor?.createdAt !== 'string' ||
          !Number.isFinite(Date.parse(nextCursor.createdAt))))
    ) {
      throw new Error('RECEIPT_NOTIFICATION.EDGE_INVALID_DISPATCH_PAGE');
    }
    if (items.length) {
      const response = await this.post(`${n8n}/webhook/${ASN_WEBHOOK}`, key, {
        items: items.map(({ ticket }) => ({ ticket })),
      });
      const acknowledgement = (await response.json()) as {
        accepted?: boolean;
      } | null;
      if (response.status !== 200 || acknowledgement?.accepted !== true) {
        throw new Error('RECEIPT_NOTIFICATION.EDGE_INVALID_DISPATCH_ACK');
      }
    }
    this.asnCursor = nextCursor ?? undefined;
  }

  private async tick(api: string, n8n: string, key: string): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await Promise.allSettled([
        this.dispatch('BILLING', api, n8n, key),
        this.dispatch('ORDERS', api, n8n, key),
      ]);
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
    const data = await this.dispatchStage(family, 'poll', async (onStatus) => {
      const poll = await this.post(
        `${api}/api/v1/seller-notification-edge/poll`,
        key,
        { family, cursor: this.cursors[family] },
        onStatus,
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
      return { items: reply.data.items, nextCursor: reply.data.nextCursor };
    });

    if (data.items.length) {
      await this.dispatchStage(family, 'webhook', async (onStatus) => {
        const webhook = await this.post(
          `${n8n}/webhook/${PATHS[family]}`,
          key,
          { items: data.items },
          onStatus,
        );
        await webhook.body?.cancel();
      });
    }
    if (data.nextCursor) this.cursors[family] = data.nextCursor;
    else delete this.cursors[family];
  }

  private async dispatchStage<T>(
    family: Family,
    stage: DispatchStage,
    operation: (onStatus: (status: number) => void) => Promise<T>,
  ): Promise<T> {
    const startedAt = performance.now();
    let statusCode: number | undefined;
    let failed = true;
    try {
      const result = await operation((status) => {
        statusCode = status;
      });
      failed = false;
      return result;
    } finally {
      const durationMs = performance.now() - startedAt;
      if (failed || durationMs >= SLOW_DISPATCH_STAGE_MS) {
        this.logger.warn({
          code: failed
            ? 'SELLER_NOTIFICATION.DISPATCH_RETRY'
            : 'SELLER_NOTIFICATION.DISPATCH_SLOW',
          family,
          stage,
          durationMs: Math.round(durationMs),
          statusCode,
        });
      }
    }
  }

  private async post(
    url: string,
    key: string,
    body: object,
    onStatus?: (status: number) => void,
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
    onStatus?.(response.status);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('SELLER_NOTIFICATION.DISPATCH_HTTP_FAILED');
    }
    return response;
  }
}
