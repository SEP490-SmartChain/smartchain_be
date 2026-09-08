import { Inject, Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';

import {
  PASSWORD_RESET_CONFIG,
  type PasswordResetConfig,
  type SmtpConfig,
} from '../config/password-reset.config';
import { passwordResetDeliveryFailed } from '../domain/password-reset.errors';
import {
  PasswordResetMailer,
  type ResetMail,
} from '../ports/password-reset-mailer.port';
import { renderPasswordResetMail } from '../templates/password-reset.template';

export const SMTP_TRANSPORTER = Symbol('SMTP_TRANSPORTER');

export function createSmtpTransporter(
  smtp: SmtpConfig,
): nodemailer.Transporter {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: smtp.requireTls,
    auth:
      smtp.user && smtp.pass ? { user: smtp.user, pass: smtp.pass } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  } as nodemailer.TransportOptions);
}

interface SmtpLikeError {
  code?: string;
  responseCode?: number;
  message?: string;
}

function isSmtpLikeError(error: unknown): error is SmtpLikeError {
  return typeof error === 'object' && error !== null;
}

export function isRetryableSmtpError(error: unknown): boolean {
  if (!isSmtpLikeError(error)) return false;

  const responseCode =
    typeof error.responseCode === 'number' ? error.responseCode : undefined;
  if (responseCode !== undefined) {
    if (responseCode >= 400 && responseCode < 500) {
      return true;
    }
    if (responseCode >= 500 && responseCode < 600) {
      return false;
    }
  }

  const code = typeof error.code === 'string' ? error.code.toUpperCase() : '';
  const transientCodes = new Set([
    'ETIMEDOUT',
    'ECONNREFUSED',
    'ECONNRESET',
    'ESOCKET',
    'EAI_AGAIN',
    'ENETUNREACH',
    'EHOSTUNREACH',
    'EPIPE',
    'ETIMED',
    'EDNS',
  ]);

  if (transientCodes.has(code)) {
    return true;
  }

  const permanentCodes = new Set(['EAUTH', 'EENVELOPE']);
  if (permanentCodes.has(code)) {
    return false;
  }

  return false;
}

@Injectable()
export class SmtpPasswordResetMailer implements PasswordResetMailer {
  private readonly logger = new Logger(SmtpPasswordResetMailer.name);
  private readonly senderDomain: string;

  constructor(
    @Inject(PASSWORD_RESET_CONFIG)
    private readonly config: PasswordResetConfig,
    @Inject(SMTP_TRANSPORTER)
    private readonly transporter: nodemailer.Transporter,
  ) {
    this.senderDomain = this.extractSenderDomain(this.config.smtp.from);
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
      await this.transporter.sendMail({
        from: this.config.smtp.from,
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
        `Password reset email delivered for deliveryId=${input.deliveryId}, messageId=${messageId}`,
      );
    } catch (error: unknown) {
      const retryable = isRetryableSmtpError(error);
      const errorCode =
        isSmtpLikeError(error) && typeof error.code === 'string'
          ? error.code
          : 'UNKNOWN';

      this.logger.error(
        `Failed to send password reset email for deliveryId=${input.deliveryId}, code=${errorCode}, retryable=${retryable}`,
      );

      throw passwordResetDeliveryFailed(
        'Failed to send password reset email.',
        error,
        retryable,
      );
    }
  }
}
