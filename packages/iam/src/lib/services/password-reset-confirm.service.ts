import { Injectable } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  passwordResetRateLimited,
  passwordResetTokenInvalid,
} from '../domain/password-reset.errors';
import type {
  ResetConfirmContext,
  ResetConfirmInput,
  ResetConfirmResult,
} from '../domain/password-reset.types';
import { PasswordResetRateLimiter } from '../ports/password-reset-rate-limiter.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';

@Injectable()
export class PasswordResetConfirmService {
  constructor(
    private readonly limiter: PasswordResetRateLimiter,
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly hasher: PasswordHasher,
    private readonly clock: AuthClock,
  ) {}

  async confirmPasswordReset(
    input: ResetConfirmInput,
    context: ResetConfirmContext,
  ): Promise<ResetConfirmResult> {
    const allowed = await this.limiter.consumeConfirmAttempt(
      this.crypto.ipDigest(context.peerIp),
    );
    if (!allowed) {
      throw passwordResetRateLimited();
    }

    const tokenHash = this.crypto.hash(input.token);
    const newPasswordHash = await this.hasher.hash(input.newPassword);

    const result = await this.repository.consumeResetToken({
      tokenHash,
      newPasswordHash,
      now: this.clock.now(),
    });

    if (result.outcome === 'invalid') {
      throw passwordResetTokenInvalid();
    }

    return { messageKey: 'auth.passwordResetConfirmed' };
  }
}
