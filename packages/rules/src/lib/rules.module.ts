import { Module } from '@nestjs/common';

import { RulesService } from './services/rules.service';

/**
 * RulesModule — public API của package `@smartchain/rules`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
