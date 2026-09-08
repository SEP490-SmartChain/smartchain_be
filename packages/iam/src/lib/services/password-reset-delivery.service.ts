import { Injectable, Logger } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import type { ResetCommand, ResetOwner } from '../domain/password-reset.types';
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

  async deliver(
    command: ResetCommand & { readonly target: ResetOwner },
    token: string,
    expiresAt: Date,
  ): Promise<'sent' | 'suppressed'> {
    const currentRecipient = await this.repository.loadReadyRecipient(
      command,
      this.clock.now(),
    );

    if (!currentRecipient) {
      this.logger.log(
        `Password reset suppressed: recipient no longer active/valid for deliveryId=${command.deliveryId}`,
      );
      return 'suppressed';
    }

    const resetUrl = this.crypto.buildLink(token);

    await this.mailer.send({
      deliveryId: command.deliveryId,
      requestId: command.requestId,
      toEmail: currentRecipient.email,
      resetUrl,
      expiresAt,
    });

    return 'sent';
  }
}
