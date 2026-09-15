import { Module } from '@nestjs/common';
import { DbModule } from '@smartchain/db';

import { StructuredAuditLogger } from './audit/structured-audit.logger';
import { PrismaWebhookEndpointRepository } from './repositories/prisma-webhook-endpoint.repository';
import { WebhookEndpointRepository } from './repositories/webhook-endpoint.repository';
import { FanoutService } from './services/fanout.service';
import { WebhookEndpointService } from './services/webhook-endpoint.service';

/**
 * FanoutModule — public API của package `@smartchain/fanout`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    FanoutService,
    WebhookEndpointService,
    StructuredAuditLogger,
    PrismaWebhookEndpointRepository,
    {
      provide: WebhookEndpointRepository,
      useClass: PrismaWebhookEndpointRepository,
    },
  ],
  exports: [FanoutService, WebhookEndpointService, WebhookEndpointRepository],
})
export class FanoutModule {}
