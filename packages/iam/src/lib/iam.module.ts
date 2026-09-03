import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { RegistrationController } from './controllers/registration.controller';
import { IamService } from './services/iam.service';
import { RegistrationService } from './services/registration.service';

/**
 * IamModule — public API của package `@smartchain/iam`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule],
  controllers: [RegistrationController],
  providers: [IamService, RegistrationService],
  exports: [IamService, RegistrationService],
})
export class IamModule {}
