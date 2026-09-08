import { Injectable, Logger } from '@nestjs/common';

import {
  PasswordResetMailer,
  type ResetMail,
} from '../ports/password-reset-mailer.port';
import { renderPasswordResetMail } from '../templates/password-reset.template';
import { SmtpEmailTransport } from './smtp-email-transport';

@Injectable()
export class SmtpPasswordResetMailer implements PasswordResetMailer {
  private readonly logger = new Logger(SmtpPasswordResetMailer.name);
  private readonly senderDomain: string;

  constructor(private readonly transport: SmtpEmailTransport) {
    this.senderDomain = this.extractSenderDomain(this.transport.config.from);
  }

  private extractSenderDomain(from: string): string {
    const atIndex = from.lastIndexOf('@');
    if (atIndex !== -1) {
      const candidate = from
        .slice(atIndex + 1)
        .replace(/[>]/g, '')
        .trim();
      if (candidate) return candidate;
    }
    return 'smartchain.local';
  }

  async send(input: ResetMail): Promise<void> {
    const rendered = renderPasswordResetMail({
      resetUrl: input.resetUrl,
      expiresAt: input.expiresAt,
    });

    const messageId = `<password-reset.${input.deliveryId}@${this.senderDomain}>`;

    try {
      await this.transport.sendMail({
        to: input.toEmail,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        messageId,
        headers: {
          'X-Request-ID': input.requestId,
          'X-Delivery-ID': input.deliveryId,
        },
      });

      this.logger.log(
        `Password reset email delivered for deliveryId=${input.deliveryId}`,
      );
    } catch (error: unknown) {
      this.logger.error(
        `Failed to send password reset email for deliveryId=${input.deliveryId}`,
      );
      throw error;
    }
  }
}
