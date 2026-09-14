import { Injectable } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { passwordResetRateLimited } from '../domain/password-reset.errors';
import type {
  ResetRequestContext,
  ResetRequestInput,
  ResetRequestResult,
} from '../domain/password-reset.types';
import { PasswordResetQueue } from '../ports/password-reset-queue.port';
import { PasswordResetRateLimiter } from '../ports/password-reset-rate-limiter.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';

@Injectable()
export class PasswordResetRequestService {
  constructor(
    private readonly limiter: PasswordResetRateLimiter,
    private readonly repository: PasswordResetRepository,
    private readonly queue: PasswordResetQueue,
    private readonly crypto: PasswordResetCrypto,
    private readonly clock: AuthClock,
  ) {}

  async requestPasswordReset(
    input: ResetRequestInput,
    context: ResetRequestContext,
  ): Promise<ResetRequestResult> {
    const email = input.email.trim().toLowerCase();

    const ipAllowed = await this.limiter.consumeIp(
      this.crypto.ipDigest(context.peerIp),
    );
    if (!ipAllowed) {
      throw passwordResetRateLimited();
    }

    const emailAllowed = await this.limiter.reserveEmail(
      this.crypto.emailDigest(email),
    );
    if (!emailAllowed) {
      return { messageKey: 'auth.passwordResetRequested' };
    }

    const target = await this.repository.findTarget(email);

    await this.queue.enqueue({
      version: 1,
      deliveryId: this.crypto.newDeliveryId(),
      target,
      requestId: context.requestId,
      requestedAt: this.clock.now().toISOString(),
      selectorDigest: this.crypto.emailDigest(email),
    });

    return { messageKey: 'auth.passwordResetRequested' };
  }
}
