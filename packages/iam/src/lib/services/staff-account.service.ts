import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ApplicationError } from '@smartchain/shared';

import { AuthClock } from '../adapters/auth-clock';
import { BullStaffInvitationQueue } from '../adapters/bull-staff-invitation-queue';
import { PasswordHasher } from '../adapters/password-hasher';
import type { AuthPrincipal } from '../domain/auth.types';
import type { StaffInvitationJob } from '../domain/staff-invitation.types';
import type {
  AcceptInvitationCommand,
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
  StaffAccountStatus,
} from '../domain/staff-account.types';
import type { CreateStaffAccountDto } from '../dto/staff-account.dto';
import { StaffAccountRepository } from '../repositories/staff-account.repository';
import { formatUtcDateTime } from '../templates/password-reset.template';

@Injectable()
export class StaffAccountService {
  constructor(
    private readonly repository: StaffAccountRepository,
    private readonly clock: AuthClock,
    private readonly config: ConfigService,
    private readonly invitationQueue: BullStaffInvitationQueue,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  /**
   * SS-384: Tạo tài khoản nhân viên và đưa vào queue gửi email mời.
   *
   * Fix P1 #2 & P1 #3:
   * - User được tạo với status PENDING (không phải ACTIVE) và passwordHash rỗng.
   * - Email KHÔNG gửi trực tiếp qua SMTP trong request (gây rollback bất đối xứng).
   * - Thay vào đó, job được đẩy vào BullMQ sau khi transaction commit.
   * - Worker sẽ gửi email với retry/idempotency (attempts: 3, backoff: exponential).
   * - Nếu queue lỗi, outbox event vẫn tồn tại để relay có thể retry.
   * - Report 3 trang 88-89.
   */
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

    const job: StaffInvitationJob = {
      version: 1,
      jobId: `invitation:${result.user.userId}`,
      tenantId,
      userId: result.user.userId,
      toEmail: dto.email,
      fullName: dto.fullName,
      inviteUrl,
      expiresAtUtc: formatUtcDateTime(expiresAt),
    };

    // Enqueue async — email gửi qua worker, không block request
    await this.invitationQueue.enqueue(job);

    return result.user;
  }

  /**
   * Fix P1 #2: Consume INVITATION token, đặt mật khẩu, kích hoạt tài khoản.
   * Report 3 trang 88-89: token dùng một lần, hết hạn sau 48h.
   */
  async acceptInvitation(
    command: AcceptInvitationCommand,
  ): Promise<StaffAccount> {
    const passwordHash = await this.passwordHasher.hash(command.newPassword);
    const account = await this.repository.acceptInvitation({
      rawToken: command.rawToken,
      passwordHash,
      acceptedAt: this.clock.now(),
    });
    if (!account) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'IAM.INVITATION_INVALID',
        message: 'Invitation token is invalid, expired, or already used.',
        messageKey: 'iam.invitationInvalid',
      });
    }
    return account;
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
