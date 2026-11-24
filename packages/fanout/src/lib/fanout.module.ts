import { Module } from '@nestjs/common';
import { DbModule } from '@orca/db';

import { StructuredAuditLogger } from './audit/structured-audit.logger';
import { RealtimeNotificationsModule } from './realtime-notifications/runtime';
import { PrismaWebhookEndpointRepository } from './repositories/prisma-webhook-endpoint.repository';
import { WebhookEndpointRepository } from './repositories/webhook-endpoint.repository';
import { WebhookEndpointService } from './services/webhook-endpoint.service';

/**
 * FanoutModule — public API của package `@orca/fanout`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, RealtimeNotificationsModule],
  controllers: [],
  providers: [
    WebhookEndpointService,
    StructuredAuditLogger,
    PrismaWebhookEndpointRepository,
    {
      provide: WebhookEndpointRepository,
      useClass: PrismaWebhookEndpointRepository,
    },
  ],
  exports: [
    WebhookEndpointService,
    WebhookEndpointRepository,
    RealtimeNotificationsModule,
  ],
})
export class FanoutModule {}
