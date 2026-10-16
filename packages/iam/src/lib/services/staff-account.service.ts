import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ApplicationError } from '@orca/shared';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordHasher } from '../adapters/password-hasher';
import { ORCA_ROLES, type AuthPrincipal } from '../domain/auth.types';
import { TENANT_STAFF_MANAGER_ROLES, decideRoles } from '../domain/authz';
import type {
  AcceptInvitationCommand,
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
  AdminStaffAccountStatus,
} from '../domain/staff-account.types';
import type {
  CreateStaffAccountDto,
  UpdateStaffProfileDto,
} from '../dto/staff-account.dto';
import { invalidAvatarReference } from '../domain/staff-account.errors';
import { StaffAccountRepository } from '../repositories/staff-account.repository';

@Injectable()
export class StaffAccountService {
  constructor(
    private readonly repository: StaffAccountRepository,
    private readonly clock: AuthClock,
    private readonly config: ConfigService,
    private readonly passwordHasher: PasswordHasher,
  ) {}

  /**
   * SS-384: Tạo tài khoản nhân viên và đưa vào queue gửi email mời.
   *
   *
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
    const maxQuota = this.config.get<number>('STAFF_QUOTA_LIMIT', 50);

    const user = await this.repository.create(
      {
        tenantId,
        email: dto.email.trim().toLowerCase(),
        fullName: dto.fullName,
        roleCode: dto.roleCode,
        invitedBy: actor.userId,
        createdAt: this.clock.now(),
      },
      maxQuota,
    );

    return user;
  }

  /**
   *  Consume INVITATION token, đặt mật khẩu, kích hoạt tài khoản.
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
    status: AdminStaffAccountStatus,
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

  async updateProfile(
    actor: AuthPrincipal,
    targetUserId: string,
    dto: UpdateStaffProfileDto,
  ): Promise<StaffAccount> {
    const resolvedTargetUserId =
      targetUserId === 'me' ? actor.userId : targetUserId;

    if (
      actor.tenantId === null &&
      (!decideRoles(actor, []).allowed ||
        !actor.roles.every((role) => ORCA_ROLES.some((code) => code === role)))
    ) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'A valid ORCA platform identity is required.',
        messageKey: 'common.forbidden',
      });
    }

    // Authority comes from the central policy (tenant staff-management roles),
    // never from an inline role-name check in the service.
    if (
      resolvedTargetUserId !== actor.userId &&
      !decideRoles(actor, TENANT_STAFF_MANAGER_ROLES).allowed
    ) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message:
          'You do not have permission to update another staff member profile.',
        messageKey: 'common.forbidden',
      });
    }

    const tenantId = actor.tenantId;
    const avatarUrl = this.validateAvatarReference(
      tenantId,
      resolvedTargetUserId,
      dto.avatarUrl,
    );

    const account = await this.repository.updateProfile({
      tenantId,
      actorUserId: actor.userId,
      targetUserId: resolvedTargetUserId,
      ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
      ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
      ...(avatarUrl !== undefined ? { avatarUrl } : {}),
      updatedAt: this.clock.now(),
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

  private validateAvatarReference(
    tenantId: string | null,
    targetUserId: string,
    reference: string | null | undefined,
  ): string | null | undefined {
    if (reference === undefined || reference === null) return reference;

    const expectedObjectPrefix =
      tenantId === null
        ? `platform/users/${targetUserId}/avatars/`
        : `tenants/${tenantId}/users/${targetUserId}/avatars/`;
    if (reference.startsWith(expectedObjectPrefix)) {
      const fileName = reference.slice(expectedObjectPrefix.length);
      if (fileName.length > 0 && !fileName.includes('/')) return reference;
      throw invalidAvatarReference();
    }

    try {
      const url = new URL(reference);
      if (
        url.protocol === 'https:' &&
        url.hostname.length > 0 &&
        url.username.length === 0 &&
        url.password.length === 0
      ) {
        return reference;
      }
    } catch {
      // The stable domain error below covers malformed references.
    }

    throw invalidAvatarReference();
  }
}
