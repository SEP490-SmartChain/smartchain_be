import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface PasswordResetConfig {
  readonly secret: string;
  readonly webOrigin: string;
}

export const PASSWORD_RESET_CONFIG = Symbol('PASSWORD_RESET_CONFIG');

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

  return {
    secret: secret.toLowerCase(),
    webOrigin: cleanOrigin,
  };
}

@Injectable()
export class PasswordResetConfigService implements PasswordResetConfig {
  readonly secret: string;
  readonly webOrigin: string;

  constructor(configService: ConfigService) {
    const validated = validatePasswordResetConfig(configService);
    this.secret = validated.secret;
    this.webOrigin = validated.webOrigin;
  }
}
