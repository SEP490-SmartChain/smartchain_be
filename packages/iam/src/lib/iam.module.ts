import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { AuthTokens } from './adapters/auth-tokens';
import { PasswordHasher } from './adapters/password-hasher';
import { IamController } from './controllers/iam.controller';
import { AuthGuard } from './guards/auth.guard';
import { AuthRepository } from './repositories/auth.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { EmailVerificationService } from './services/email-verification.service';
import { EmailService } from './services/email.service';
import { IamService } from './services/iam.service';

@Module({
  imports: [ConfigModule, DbModule],
  controllers: [IamController],
  providers: [
    IamService,
    EmailService,
    EmailVerificationService,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    AuthGuard,
    { provide: AuthRepository, useClass: PrismaAuthRepository },
  ],
  exports: [IamService, EmailService, EmailVerificationService, AuthGuard],
})
export class IamModule {}
