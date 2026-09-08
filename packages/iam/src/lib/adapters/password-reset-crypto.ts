import { Inject, Injectable } from '@nestjs/common';
import { createHash, createHmac, randomUUID } from 'node:crypto';

import {
  PASSWORD_RESET_CONFIG,
  type PasswordResetConfig,
} from '../config/password-reset.config';
import type { ResetCommand, ResetOwner } from '../domain/password-reset.types';

@Injectable()
export class PasswordResetCrypto {
  private readonly secretBuffer: Buffer;
  private readonly webOrigin: string;

  constructor(
    @Inject(PASSWORD_RESET_CONFIG)
    config: PasswordResetConfig,
  ) {
    this.secretBuffer = Buffer.from(config.secret, 'hex');
    this.webOrigin = config.webOrigin;
  }

  newDeliveryId(): string {
    return randomUUID();
  }

  emailDigest(email: string): string {
    const normalized = email.trim().toLowerCase();
    const context = JSON.stringify([
      'smartchain.password-reset.email.v1',
      normalized,
    ]);
    return createHmac('sha256', this.secretBuffer)
      .update(context)
      .digest('hex');
  }

  ipDigest(ip: string): string {
    const normalized = ip.trim().toLowerCase();
    const context = JSON.stringify([
      'smartchain.password-reset.ip.v1',
      normalized,
    ]);
    return createHmac('sha256', this.secretBuffer)
      .update(context)
      .digest('hex');
  }

  issue(command: ResetCommand & { readonly target: ResetOwner }): string {
    const context = JSON.stringify([
      'smartchain.password-reset.v1',
      command.deliveryId,
      command.target.tenantId,
      command.target.userId,
      command.selectorDigest,
    ]);
    const mac = createHmac('sha256', this.secretBuffer)
      .update(context)
      .digest('base64url');
    return `${command.deliveryId}.${mac}`;
  }

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  buildLink(token: string): string {
    const url = new URL('/reset-password', this.webOrigin);
    url.hash = new URLSearchParams({ token }).toString();
    return url.toString();
  }
}
