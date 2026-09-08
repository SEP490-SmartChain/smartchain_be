import { Inject, Injectable } from '@nestjs/common';
import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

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

  verify(
    token: string,
    target: { tenantId: string; userId: string; email: string },
  ): boolean {
    const dotIndex = token.indexOf('.');
    if (dotIndex === -1) return false;
    const deliveryId = token.slice(0, dotIndex);
    const mac = token.slice(dotIndex + 1);
    if (!deliveryId || !mac) return false;

    const selectorDigest = this.emailDigest(target.email);
    const context = JSON.stringify([
      'smartchain.password-reset.v1',
      deliveryId,
      target.tenantId,
      target.userId,
      selectorDigest,
    ]);
    const expectedMac = createHmac('sha256', this.secretBuffer)
      .update(context)
      .digest('base64url');

    if (mac.length !== expectedMac.length) return false;
    try {
      return timingSafeEqual(Buffer.from(mac), Buffer.from(expectedMac));
    } catch {
      return false;
    }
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
