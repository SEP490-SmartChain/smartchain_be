import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

import { ApplicationError } from '@smartchain/shared';

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly from: string;
  readonly user?: string;
  readonly pass?: string;
  readonly secure: boolean;
  readonly requireTls: boolean;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  messageId?: string;
  headers?: Record<string, string>;
}

export interface SmtpLikeError {
  code?: string;
  responseCode?: number;
  message?: string;
}

export function isSmtpLikeError(error: unknown): error is SmtpLikeError {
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
    'SMTP_TIMEOUT',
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

export function parseBoolean(value: unknown, defaultValue: boolean): boolean {
  if (value === undefined || value === null || value === '') {
    return defaultValue;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1') return true;
    if (trimmed === 'false' || trimmed === '0') return false;
  }
  return defaultValue;
}

export function validateSmtpConfig(configService: ConfigService): SmtpConfig {
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const isProdOrStaging = nodeEnv === 'production' || nodeEnv === 'staging';

  const rawHost = configService.get<string>('SMTP_HOST', '127.0.0.1').trim();
  const host = rawHost === 'localhost' ? '127.0.0.1' : rawHost;
  if (!host) {
    throw new Error('SMTP_HOST is required.');
  }

  const rawPort = configService.get<number | string>('SMTP_PORT', 1025);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }

  const from = configService
    .get<string>('SMTP_FROM', 'no-reply@smartchain.local')
    .trim();
  if (!from || /[\r\n]/.test(from)) {
    throw new Error(
      'SMTP_FROM must be a valid email without CR/LF characters.',
    );
  }

  const user = configService.get<string>('SMTP_USER');
  const pass = configService.get<string>('SMTP_PASSWORD');
  const hasUser = Boolean(user && user.trim());
  const hasPass = Boolean(pass && pass.trim());
  if ((hasUser && !hasPass) || (!hasUser && hasPass)) {
    throw new Error(
      'SMTP_USER and SMTP_PASSWORD must either both be provided or both be omitted.',
    );
  }

  const secure = parseBoolean(configService.get('SMTP_SECURE'), false);
  const defaultRequireTls = isProdOrStaging;
  const requireTls = parseBoolean(
    configService.get('SMTP_REQUIRE_TLS'),
    defaultRequireTls,
  );

  if (isProdOrStaging && !requireTls && !secure) {
    throw new Error(
      'SMTP must use secure or requireTLS in production and staging environments.',
    );
  }

  return {
    host,
    port,
    from,
    user: hasUser && user ? user.trim() : undefined,
    pass: hasPass && pass ? pass : undefined,
    secure,
    requireTls,
  };
}

@Injectable()
export class SmtpEmailTransport {
  private readonly logger = new Logger(SmtpEmailTransport.name);
  readonly config: SmtpConfig;

  constructor(configService: ConfigService) {
    this.config = validateSmtpConfig(configService);
  }

  createTransporter(): nodemailer.Transporter {
    return nodemailer.createTransport({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      requireTLS: this.config.requireTls,
      auth:
        this.config.user && this.config.pass
          ? { user: this.config.user, pass: this.config.pass }
          : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    } as nodemailer.TransportOptions);
  }

  async sendMail(options: SendMailOptions, timeoutMs = 30000): Promise<void> {
    const transporter = this.createTransporter();
    let timer: NodeJS.Timeout | null = null;

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;

        timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try {
              transporter.close();
            } catch {
              // ignore
            }
            reject(
              new ApplicationError({
                category: 'DEPENDENCY_UNAVAILABLE',
                code: 'SMTP_TIMEOUT',
                message: 'SMTP send operation timed out after 30 seconds.',
                messageKey: 'auth.emailSendFailed',
                retryable: true,
              }),
            );
          }
        }, timeoutMs);

        transporter.sendMail(
          {
            from: this.config.from,
            to: options.to,
            subject: options.subject,
            html: options.html,
            text: options.text,
            messageId: options.messageId,
            headers: options.headers,
          },
          (err) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            try {
              transporter.close();
            } catch {
              // ignore
            }

            if (err) {
              const retryable = isRetryableSmtpError(err);
              const code =
                isSmtpLikeError(err) && typeof err.code === 'string'
                  ? err.code
                  : 'SMTP_SEND_FAILED';

              reject(
                new ApplicationError({
                  category: 'DEPENDENCY_UNAVAILABLE',
                  code,
                  message: 'Failed to send email via SMTP.',
                  messageKey: 'auth.emailSendFailed',
                  cause: err,
                  retryable,
                }),
              );
            } else {
              resolve();
            }
          },
        );
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
