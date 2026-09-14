import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface PasswordResetConfig {
  readonly secret: string;
  readonly webOrigin: string;
}

export const PASSWORD_RESET_CONFIG = Symbol('PASSWORD_RESET_CONFIG');

const HEX_64 = /^[0-9a-f]{64}$/i;

export function validatePasswordResetConfig(
  configService: ConfigService,
): PasswordResetConfig {
  const secret = configService.get<string>('PASSWORD_RESET_SECRET');
  if (!secret || !HEX_64.test(secret)) {
    throw new Error(
      'PASSWORD_RESET_SECRET must be a 64-character hexadecimal string.',
    );
  }

  const rawOrigin = configService.get<string>(
    'AUTH_WEB_ORIGIN',
    'http://localhost:2324',
  );
  let webOrigin: string;
  try {
    webOrigin = new URL(rawOrigin).origin;
  } catch {
    throw new Error('AUTH_WEB_ORIGIN must be a valid URL.');
  }

  return { secret: secret.toLowerCase(), webOrigin };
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
