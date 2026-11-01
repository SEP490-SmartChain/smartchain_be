import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

import { ApplicationError } from '@orca/shared';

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

const TRANSIENT_SOCKET_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ESOCKET',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EPIPE',
]);

function parseBoolean(
  value: unknown,
  fallback: boolean,
  name: string,
): boolean {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new Error(`Invalid boolean value for ${name}. Expected true/false.`);
}

/** A retry only makes sense for transient network failures and SMTP 4xx. */
export function isRetryableSmtpError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const responseCode = (error as { responseCode?: number }).responseCode;
  if (typeof responseCode === 'number') {
    return responseCode >= 400 && responseCode < 500;
  }
  const code = (error as { code?: string }).code;
  return (
    typeof code === 'string' && TRANSIENT_SOCKET_CODES.has(code.toUpperCase())
  );
}

function isTimeoutError(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null
      ? (error as { code?: string }).code
      : undefined;
  return code === 'ETIMEDOUT' || code === 'ESOCKET';
}

export function validateSmtpConfig(configService: ConfigService): SmtpConfig {
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const isProdOrStaging = nodeEnv === 'production' || nodeEnv === 'staging';

  const rawHost = configService.get<string>('SMTP_HOST', '127.0.0.1').trim();
  const host = rawHost === 'localhost' ? '127.0.0.1' : rawHost;
  if (!host) {
    throw new Error('SMTP_HOST is required.');
  }

  const port = Number(configService.get<number | string>('SMTP_PORT', 1025));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }

  const from = configService
    .get<string>('SMTP_FROM', 'no-reply@orca.local')
    .trim();
  if (!from || /[\r\n]/.test(from)) {
    throw new Error(
      'SMTP_FROM must be a valid email without CR/LF characters.',
    );
  }

  const user = configService.get<string>('SMTP_USER')?.trim() || undefined;
  const pass = configService.get<string>('SMTP_PASSWORD') || undefined;
  if (Boolean(user) !== Boolean(pass)) {
    throw new Error(
      'SMTP_USER and SMTP_PASSWORD must both be provided or both omitted.',
    );
  }

  const secure = parseBoolean(
    configService.get('SMTP_SECURE'),
    false,
    'SMTP_SECURE',
  );
  const requireTls = parseBoolean(
    configService.get('SMTP_REQUIRE_TLS'),
    isProdOrStaging,
    'SMTP_REQUIRE_TLS',
  );
  if (isProdOrStaging && !secure && !requireTls) {
    throw new Error(
      'SMTP must use SMTP_SECURE or SMTP_REQUIRE_TLS in production and staging.',
    );
  }

  return { host, port, from, user, pass, secure, requireTls };
}

@Injectable()
export class SmtpEmailTransport {
  onModuleDestroy(): void {
    this.transporter.close();
  }
  readonly config: SmtpConfig;
  private readonly transporter: nodemailer.Transporter;

  constructor(configService: ConfigService) {
    this.config = validateSmtpConfig(configService);
    this.transporter = nodemailer.createTransport({
      host: this.config.host,
      port: this.config.port,
      secure: this.config.secure,
      requireTLS: this.config.requireTls,
      auth:
        this.config.user && this.config.pass
          ? { user: this.config.user, pass: this.config.pass }
          : undefined,
      tls: { rejectUnauthorized: true },
      pool: true,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    } as nodemailer.TransportOptions);
  }

  async sendMail(options: SendMailOptions): Promise<void> {
    try {
      await this.transporter.sendMail({
        from: this.config.from,
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
        messageId: options.messageId,
        headers: options.headers,
      });
    } catch (err: unknown) {
      const timeout = isTimeoutError(err);
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: timeout ? 'EMAIL.TIMEOUT' : 'EMAIL.SEND_FAILED',
        message: timeout
          ? 'SMTP send operation timed out.'
          : 'Failed to send email via SMTP.',
        messageKey: 'auth.emailSendFailed',
        cause: err,
        retryable: timeout || isRetryableSmtpError(err),
      });
    }
  }
}
