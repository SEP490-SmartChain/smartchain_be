import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmailService } from './email.service';
import type { CreateStaffAccountDto } from '../dto/staff-account.dto';
import { formatUtcDateTime } from '../templates/password-reset.template';

import { ApplicationError } from '@smartchain/shared';

import { AuthClock } from '../adapters/auth-clock';
import type { AuthPrincipal } from '../domain/auth.types';
import type {
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
  StaffAccountStatus,
} from '../domain/staff-account.types';
import { StaffAccountRepository } from '../repositories/staff-account.repository';

@Injectable()
export class StaffAccountService {
  constructor(
    private readonly repository: StaffAccountRepository,
    private readonly clock: AuthClock,
    private readonly config: ConfigService,
    @Optional() private readonly emailService?: EmailService,
  ) {}

  async create(
    actor: AuthPrincipal,
    dto: CreateStaffAccountDto,
  ): Promise<StaffAccount> {
    const tenantId = this.tenantId(actor);
    const result = await this.repository.create({
      tenantId,
      email: dto.email,
      fullName: dto.fullName,
      roleCode: dto.roleCode,
      invitedBy: actor.userId,
      createdAt: this.clock.now(),
    });

    const frontendUrl = this.config.get<string>(
      'FRONTEND_URL',
      'http://localhost:4200',
    );
    const inviteUrl = `${frontendUrl}/accept-invite?token=${result.rawToken}`;

    const expiresAt = new Date(
      this.clock.now().getTime() + 48 * 60 * 60 * 1000,
    );

    if (this.emailService) {
      await this.emailService.sendInvitationEmail({
        toEmail: dto.email,
        fullName: dto.fullName,
        inviteUrl,
        expiresAtUtc: formatUtcDateTime(expiresAt),
      });
    }

    return result.user;
  }

  list(
    actor: AuthPrincipal,
    filter: StaffAccountListFilter,
  ): Promise<StaffAccountPage> {
    return this.repository.list(this.tenantId(actor), filter);
  }

  async changeStatus(
    actor: AuthPrincipal,
    targetUserId: string,
    status: StaffAccountStatus,
  ): Promise<StaffAccount> {
    if (status === 'LOCKED' && targetUserId === actor.userId) {
      throw new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'IAM.SELF_LOCK_FORBIDDEN',
        message: 'You cannot lock your own administrative account.',
        messageKey: 'iam.selfLockForbidden',
      });
    }
    const account = await this.repository.changeStatus({
      tenantId: this.tenantId(actor),
      actorUserId: actor.userId,
      targetUserId,
      status,
      changedAt: this.clock.now(),
    });
    if (!account) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'IAM.STAFF_ACCOUNT_NOT_FOUND',
        message: 'Staff account was not found in this workspace.',
        messageKey: 'iam.staffAccountNotFound',
      });
    }
    return account;
  }

  private tenantId(actor: AuthPrincipal): string {
    if (actor.tenantId === null) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'A tenant workspace is required.',
        messageKey: 'common.forbidden',
      });
    }
    return actor.tenantId;
  }
}
