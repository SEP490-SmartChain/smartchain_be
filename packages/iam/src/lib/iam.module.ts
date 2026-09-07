import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { AuthClock } from './adapters/auth-clock';
import { AuthTokens } from './adapters/auth-tokens';
import { PasswordHasher } from './adapters/password-hasher';
import { AuthGuard } from './guards/auth.guard';
import { AuthRepository } from './repositories/auth.repository';
import { PrismaAuthRepository } from './repositories/prisma-auth.repository';
import { IamService } from './services/iam.service';
import { RegistrationService } from './services/registration.service';

@Module({
  imports: [ConfigModule, DbModule],
  providers: [
    IamService,
    RegistrationService,
    AuthClock,
    AuthTokens,
    PasswordHasher,
    AuthGuard,
    { provide: AuthRepository, useClass: PrismaAuthRepository },
  ],
  exports: [IamService, RegistrationService, AuthGuard],
})
export class IamModule {}
