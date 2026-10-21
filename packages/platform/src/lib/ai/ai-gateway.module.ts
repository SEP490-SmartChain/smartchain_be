import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AiInferenceLogStore } from '@orca/db';
import { PackagingAi } from '@orca/shared';

import { AiDailyQuota } from './ai-daily-quota';
import { AiGatewayService } from './ai-gateway.service';
import { ClaudePackagingProvider } from './claude-packaging.provider';

@Module({
  imports: [ConfigModule],
  providers: [
    AiGatewayService,
    { provide: PackagingAi, useExisting: AiGatewayService },
    AiDailyQuota,
    AiInferenceLogStore,
    ClaudePackagingProvider,
  ],
  exports: [AiGatewayService, PackagingAi],
})
export class AiGatewayModule {}
