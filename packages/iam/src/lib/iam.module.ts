import { Module } from '@nestjs/common';

import { IamService } from './services/iam.service';

/**
 * IamModule — public API của package `@smartchain/iam`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [IamService],
  exports: [IamService],
})
export class IamModule {}
