import { Injectable } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  passwordResetConfirmationMismatch,
  passwordResetRateLimited,
  passwordResetSameAsCurrent,
  passwordResetTokenInvalid,
} from '../domain/password-reset.errors';
import type {
  ResetConfirmContext,
  ResetConfirmInput,
  ResetConfirmResult,
  ResetVerifyResult,
} from '../domain/password-reset.types';
import { PasswordResetRateLimiter } from '../ports/password-reset-rate-limiter.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';

@Injectable()
export class PasswordResetConfirmService {
  constructor(
    private readonly limiter: PasswordResetRateLimiter,
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly clock: AuthClock,
  ) {}

  async confirmPasswordReset(
    input: ResetConfirmInput,
    context: ResetConfirmContext,
  ): Promise<ResetConfirmResult> {
    if (input.newPassword !== input.confirmNewPassword) {
      throw passwordResetConfirmationMismatch();
    }

    const allowed = await this.limiter.consumeConfirmAttempt(
      this.crypto.ipDigest(context.peerIp),
    );
    if (!allowed) {
      throw passwordResetRateLimited();
    }

    const tokenHash = this.crypto.hash(input.token);

    const result = await this.repository.consumeResetToken({
      tokenHash,
      newPassword: input.newPassword,
      now: this.clock.now(),
    });

    if (result.outcome === 'same_as_current') {
      throw passwordResetSameAsCurrent();
    }
    if (result.outcome === 'invalid') {
      throw passwordResetTokenInvalid();
    }

    return { messageKey: 'auth.passwordResetConfirmed' };
  }

  async verifyResetToken(
    token: string,
    context: ResetConfirmContext,
  ): Promise<ResetVerifyResult> {
    const allowed = await this.limiter.consumeConfirmAttempt(
      this.crypto.ipDigest(context.peerIp),
    );
    if (!allowed) {
      throw passwordResetRateLimited();
    }

    const valid = await this.repository.verifyResetToken(
      this.crypto.hash(token),
      this.clock.now(),
    );
    return { valid };
  }
}
