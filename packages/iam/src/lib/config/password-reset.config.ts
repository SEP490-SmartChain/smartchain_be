import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly from: string;
  readonly user?: string;
  readonly pass?: string;
  readonly secure: boolean;
  readonly requireTls: boolean;
}

export interface PasswordResetConfig {
  readonly secret: string;
  readonly webOrigin: string;
  readonly smtp: SmtpConfig;
}

export const PASSWORD_RESET_CONFIG = Symbol('PASSWORD_RESET_CONFIG');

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

export function validatePasswordResetConfig(
  configService: ConfigService,
): PasswordResetConfig {
  const nodeEnv = configService.get<string>('NODE_ENV', 'development');
  const isProdOrStaging = nodeEnv === 'production' || nodeEnv === 'staging';

  // 1. Secret
  let secret = configService.get<string>('PASSWORD_RESET_SECRET');
  if (!secret || typeof secret !== 'string') {
    if (isProdOrStaging) {
      throw new Error('PASSWORD_RESET_SECRET is required.');
    }
    secret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  }
  const isHex64 = /^[0-9a-fA-F]{64}$/.test(secret);
  if (!isHex64) {
    throw new Error(
      'PASSWORD_RESET_SECRET must be a 64-character hexadecimal string.',
    );
  }

  // 2. Web Origin
  const webOrigin = configService.get<string>(
    'AUTH_WEB_ORIGIN',
    'http://localhost:2324',
  );
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webOrigin);
  } catch {
    throw new Error('AUTH_WEB_ORIGIN must be a valid URL.');
  }

  if (parsedUrl.username || parsedUrl.password) {
    throw new Error('AUTH_WEB_ORIGIN must not contain credentials.');
  }
  if (parsedUrl.search || parsedUrl.hash) {
    throw new Error('AUTH_WEB_ORIGIN must not contain query or fragment.');
  }
  if (parsedUrl.pathname !== '/' && parsedUrl.pathname !== '') {
    throw new Error('AUTH_WEB_ORIGIN must not contain a path.');
  }

  if (isProdOrStaging) {
    if (parsedUrl.protocol !== 'https:') {
      throw new Error(
        'AUTH_WEB_ORIGIN must use HTTPS in production or staging.',
      );
    }
  } else {
    if (
      parsedUrl.protocol !== 'https:' &&
      parsedUrl.hostname !== 'localhost' &&
      parsedUrl.hostname !== '127.0.0.1'
    ) {
      throw new Error(
        'AUTH_WEB_ORIGIN must use HTTPS or localhost/127.0.0.1 in non-production environments.',
      );
    }
  }
  const cleanOrigin = parsedUrl.origin;

  // 3. SMTP Config
  const host = configService.get<string>('SMTP_HOST', '127.0.0.1').trim();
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

  return {
    secret: secret.toLowerCase(),
    webOrigin: cleanOrigin,
    smtp: {
      host,
      port,
      from,
      user: hasUser && user ? user.trim() : undefined,
      pass: hasPass && pass ? pass : undefined,
      secure,
      requireTls,
    },
  };
}

@Injectable()
export class PasswordResetConfigService implements PasswordResetConfig {
  readonly secret: string;
  readonly webOrigin: string;
  readonly smtp: SmtpConfig;

  constructor(configService: ConfigService) {
    const validated = validatePasswordResetConfig(configService);
    this.secret = validated.secret;
    this.webOrigin = validated.webOrigin;
    this.smtp = validated.smtp;
  }
}
