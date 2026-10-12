import { Injectable } from '@nestjs/common';

import { WebhookDeliveryConfig } from '../config/webhook-delivery.config';
import { assertSafeWebhookUrl } from '../webhooks/webhook-url-guard';

@Injectable()
export class WebhookDeliveryTransport {
  constructor(private readonly config: WebhookDeliveryConfig) {}

  async validate(url: string): Promise<void> {
    await assertSafeWebhookUrl(url);
  }

  async post(
    url: string,
    body: string,
    headers: Readonly<Record<string, string>>,
  ): Promise<number> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST',
        body,
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });
      // Receiver body is untrusted and unnecessary for ACK. Cancel without buffering it.
      await response.body?.cancel();
      return response.status;
    } finally {
      clearTimeout(timeout);
    }
  }
}
