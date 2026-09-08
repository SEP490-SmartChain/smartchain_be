import { Injectable, Logger } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  passwordResetDeliveryFailed,
  passwordResetJobInvalid,
} from '../domain/password-reset.errors';
import {
  PASSWORD_RESET_TTL_SECONDS,
  type ResetCommand,
  type ResetOwner,
} from '../domain/password-reset.types';
import { PasswordResetMailer } from '../ports/password-reset-mailer.port';
import { PasswordResetRepository } from '../repositories/password-reset.repository';

@Injectable()
export class PasswordResetDeliveryService {
  private readonly logger = new Logger(PasswordResetDeliveryService.name);

  constructor(
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly clock: AuthClock,
    private readonly mailer: PasswordResetMailer,
  ) {}

  async deliver(command: ResetCommand): Promise<void> {
    if (command.target === null) {
      this.logger.log(
        `Password reset skipped: no target owner for deliveryId=${command.deliveryId}`,
      );
      return;
    }

    const target: ResetOwner = command.target;
    const requestedAtMs = Date.parse(command.requestedAt);
    if (Number.isNaN(requestedAtMs)) {
      throw passwordResetJobInvalid('Invalid requestedAt timestamp.');
    }

    const now = this.clock.now();
    const nowMs = now.getTime();
    const expiresAt = new Date(
      requestedAtMs + PASSWORD_RESET_TTL_SECONDS * 1000,
    );

    if (nowMs >= expiresAt.getTime()) {
      this.logger.log(
        `Password reset skipped: expired requestedAt=${command.requestedAt} for deliveryId=${command.deliveryId}`,
      );
      return;
    }

    const commandWithTarget = {
      ...command,
      target,
    };

    const token = this.crypto.issue(commandWithTarget);
    const tokenHash = this.crypto.hash(token);

    const prepared = await this.repository.prepare({
      command: commandWithTarget,
      tokenHash,
      expiresAt,
      now,
    });

    if (prepared.outcome !== 'ready') {
      this.logger.log(
        `Password reset skipped: outcome=${prepared.outcome} for deliveryId=${command.deliveryId}`,
      );
      return;
    }

    const currentRecipient = await this.repository.loadReadyRecipient(
      commandWithTarget,
      now,
    );

    if (!currentRecipient) {
      this.logger.log(
        `Password reset suppressed: recipient no longer active/valid for deliveryId=${command.deliveryId}`,
      );
      return;
    }

    const resetUrl = this.crypto.buildLink(token);

    try {
      await this.mailer.send({
        deliveryId: command.deliveryId,
        requestId: command.requestId,
        toEmail: currentRecipient.email,
        resetUrl,
        expiresAt,
      });
    } catch (error: unknown) {
      const isRetryable =
        typeof error === 'object' && error !== null && 'retryable' in error
          ? Boolean((error as { retryable?: boolean }).retryable)
          : true;
      const errorCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: string }).code)
          : 'AUTH.PASSWORD_RESET_DELIVERY_FAILED';

      await this.repository.recordFailure(
        target,
        command.deliveryId,
        errorCode,
        !isRetryable,
        this.clock.now(),
      );

      if (error instanceof Error) {
        throw error;
      }
      throw passwordResetDeliveryFailed(
        'Failed to deliver password reset email.',
        error,
        isRetryable,
      );
    }

    await this.repository.markPublished(
      target,
      command.deliveryId,
      this.clock.now(),
    );
  }
}
