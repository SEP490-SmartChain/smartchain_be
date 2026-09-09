import { Injectable, Logger } from '@nestjs/common';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { passwordResetStateConflict } from '../domain/password-reset.errors';
import {
  PASSWORD_RESET_SMTP_DEADLINE_MS,
  type ResetCommand,
  type ResetOwner,
} from '../domain/password-reset.types';
import { PasswordResetMailer } from '../ports/password-reset-mailer.port';
import { PasswordResetRepository } from './../repositories/password-reset.repository';

export type DeliverResult =
  | { readonly outcome: 'sent' }
  | { readonly outcome: 'suppressed' }
  | { readonly outcome: 'busy'; readonly retryAfterMs: number };

@Injectable()
export class PasswordResetDeliveryService {
  private readonly logger = new Logger(PasswordResetDeliveryService.name);

  constructor(
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly mailer: PasswordResetMailer,
  ) {}

  async deliver(
    command: ResetCommand & { readonly target: ResetOwner },
    token: string,
    expiresAt: Date,
    leaseId: string,
  ): Promise<DeliverResult> {
    const hrStart = process.hrtime.bigint();
    const check = await this.repository.loadReadyRecipient(command, leaseId);

    if (check.status === 'busy') {
      return { outcome: 'busy', retryAfterMs: check.retryAfterMs };
    }

    if (check.status === 'suppressed') {
      this.logger.log(
        `Password reset suppressed: recipient no longer active/valid for deliveryId=${command.deliveryId}`,
      );
      return { outcome: 'suppressed' };
    }

    const elapsedMs = Number((process.hrtime.bigint() - hrStart) / 1_000_000n);
    const tokenRemainingMs = check.tokenRemainingMs - elapsedMs;
    const leaseRemainingMs = check.leaseRemainingMs - elapsedMs;

    if (tokenRemainingMs <= 0) {
      this.logger.log(
        `Password reset suppressed: token expired during pre-send check for deliveryId=${command.deliveryId}`,
      );
      return { outcome: 'suppressed' };
    }

    if (leaseRemainingMs <= 0) {
      throw passwordResetStateConflict(
        'Delivery lease expired before SMTP dispatch.',
      );
    }

    if (leaseRemainingMs < PASSWORD_RESET_SMTP_DEADLINE_MS) {
      return {
        outcome: 'busy',
        retryAfterMs: Math.max(1000, leaseRemainingMs),
      };
    }

    const resetUrl = this.crypto.buildLink(token);

    try {
      await this.mailer.send({
        deliveryId: command.deliveryId,
        requestId: command.requestId,
        toEmail: check.recipient.email,
        resetUrl,
        expiresAt,
      });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null) {
        Object.defineProperty(err, '__phase', {
          value: 'smtp',
          enumerable: false,
          configurable: true,
        });
      }
      throw err;
    }

    return { outcome: 'sent' };
  }
}
