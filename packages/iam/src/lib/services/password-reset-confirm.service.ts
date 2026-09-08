import { Injectable, Logger } from '@nestjs/common';

import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  passwordResetInvalidToken,
  passwordResetTokenAlreadyUsed,
  passwordResetTokenExpired,
} from '../domain/password-reset.errors';
import type { ResetConfirmResult } from '../domain/password-reset.types';
import type { ResetPasswordDto } from '../dto/reset-password.dto';
import { PasswordResetRepository } from '../repositories/password-reset.repository';

@Injectable()
export class PasswordResetConfirmService {
  private readonly logger = new Logger(PasswordResetConfirmService.name);

  constructor(
    private readonly repository: PasswordResetRepository,
    private readonly crypto: PasswordResetCrypto,
    private readonly hasher: PasswordHasher,
  ) {}

  async confirm(dto: ResetPasswordDto): Promise<ResetConfirmResult> {
    const dotIndex = dto.token.indexOf('.');
    if (dotIndex <= 0 || dotIndex === dto.token.length - 1) {
      throw passwordResetInvalidToken('Malformed password reset token.');
    }

    const deliveryId = dto.token.slice(0, dotIndex);
    const tokenRecord =
      await this.repository.findTokenForRedemption(deliveryId);

    if (!tokenRecord) {
      this.logger.warn(
        `Password reset token not found for deliveryId: ${deliveryId}`,
      );
      throw passwordResetInvalidToken('Token not found.');
    }

    if (tokenRecord.usedAt !== null) {
      this.logger.warn(
        `Password reset token already used for deliveryId: ${deliveryId}`,
      );
      throw passwordResetTokenAlreadyUsed();
    }

    const now = new Date();
    if (tokenRecord.expiresAt <= now) {
      this.logger.warn(
        `Password reset token expired for deliveryId: ${deliveryId}`,
      );
      throw passwordResetTokenExpired();
    }

    const { user } = tokenRecord;
    if (
      user.deletedAt !== null ||
      user.status !== 'ACTIVE' ||
      user.tenant.deletedAt !== null ||
      user.tenant.status !== 'ACTIVE'
    ) {
      this.logger.warn(
        `Password reset user/workspace inactive for deliveryId: ${deliveryId}`,
      );
      throw passwordResetInvalidToken('Account or workspace is inactive.');
    }

    // Verify SHA256 hash stored in database
    const computedHash = this.crypto.hash(dto.token);
    if (computedHash !== tokenRecord.tokenHash) {
      this.logger.warn(
        `Password reset token hash mismatch for deliveryId: ${deliveryId}`,
      );
      throw passwordResetInvalidToken('Token hash mismatch.');
    }

    // Verify HMAC signature
    const isSignatureValid = this.crypto.verify(dto.token, {
      tenantId: tokenRecord.tenantId,
      userId: tokenRecord.userId,
      email: user.email,
    });

    if (!isSignatureValid) {
      this.logger.warn(
        `Password reset token signature invalid for deliveryId: ${deliveryId}`,
      );
      throw passwordResetInvalidToken('Invalid token signature.');
    }

    // Hash new password and atomic redemption
    const newPasswordHash = await this.hasher.hash(dto.newPassword);

    await this.repository.redeemPassword({
      deliveryId,
      tenantId: tokenRecord.tenantId,
      userId: tokenRecord.userId,
      newPasswordHash,
      now,
    });

    this.logger.log(
      `Password reset successful for user ${tokenRecord.userId} in tenant ${tokenRecord.tenantId}`,
    );

    return {
      messageKey: 'auth.passwordResetSuccess',
    };
  }
}
