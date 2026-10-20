import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { AiInferenceLogStore } from '@orca/db';

import { AiDailyQuota } from './ai-daily-quota';
import { AiGatewayService } from './ai-gateway.service';
import { ClaudePackagingProvider } from './claude-packaging.provider';

@Module({
  imports: [ConfigModule],
  providers: [
    AiGatewayService,
    AiDailyQuota,
    AiInferenceLogStore,
    ClaudePackagingProvider,
  ],
  exports: [AiGatewayService],
})
export class AiGatewayModule {}
