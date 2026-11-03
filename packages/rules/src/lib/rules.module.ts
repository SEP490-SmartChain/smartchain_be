import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { AllocationPolicyPort } from '@orca/shared';
import { AllocationPolicyService } from './services/allocation-policy.service';

import { RulesService } from './services/rules.service';
import { RuleEngine } from './services/rule-engine.service';
import { DispatchRuleReader } from './services/dispatch-rule-reader';
import { RuleConfigurationRepository } from './ports/rule-configuration.repository';
import { RuleSnapshotCache } from './ports/rule-snapshot-cache';
import { PrismaRuleConfigurationRepository } from './repositories/prisma-rule-configuration.repository';
import { RedisRuleSnapshotCache } from './adapters/redis-rule-snapshot-cache';

/**
 * RulesModule — public API của package `@orca/rules`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, ConfigModule],
  controllers: [],
  providers: [
    RulesService,
    RuleEngine,
    DispatchRuleReader,
    { provide: AllocationPolicyPort, useClass: AllocationPolicyService },
    {
      provide: RuleConfigurationRepository,
      useClass: PrismaRuleConfigurationRepository,
    },
    { provide: RuleSnapshotCache, useClass: RedisRuleSnapshotCache },
  ],
  exports: [RulesService, RuleEngine, DispatchRuleReader, AllocationPolicyPort],
})
export class RulesModule {
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: RulesModule, imports: options.imports };
  }
}
