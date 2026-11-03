import type { AuthRole } from './auth.types';
import type { InvitableRole } from '../dto/staff-account.dto';

export const STAFF_ACCOUNT_STATUSES = ['ACTIVE', 'LOCKED', 'PENDING'] as const;
export type StaffAccountStatus = (typeof STAFF_ACCOUNT_STATUSES)[number];

export const ADMIN_STAFF_ACCOUNT_STATUSES = ['ACTIVE', 'LOCKED'] as const;
export type AdminStaffAccountStatus =
  (typeof ADMIN_STAFF_ACCOUNT_STATUSES)[number];

export interface StaffAccount {
  readonly userId: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
  readonly roles: readonly AuthRole[];
  readonly lastSessionAt: Date | null;
  readonly status: StaffAccountStatus;
}

export interface StaffAccountPage {
  readonly items: readonly StaffAccount[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

export interface StaffAccountListFilter {
  readonly limit: number;
  readonly cursor?: string;
  readonly search?: string;
  readonly role?: AuthRole;
  readonly status?: StaffAccountStatus;
}

export interface ChangeStaffAccountStatusCommand {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly targetUserId: string;
  readonly status: AdminStaffAccountStatus;
  readonly changedAt: Date;
}

export interface UpdateStaffProfileCommand {
  readonly tenantId: string | null;
  readonly actorUserId: string;
  readonly targetUserId: string;
  readonly fullName?: string;
  readonly phone?: string | null;
  readonly avatarUrl?: string | null;
  readonly updatedAt: Date;
}

export interface CreateStaffAccountCommand {
  readonly tenantId: string;
  readonly email: string;
  readonly fullName: string;
  readonly roleCode: InvitableRole;
  readonly invitedBy: string;
  readonly createdAt: Date;
}

/** Token thô trả về sau khi tạo user để gắn vào link email mời */
export interface StaffInvitationToken {
  readonly userId: string;
  readonly tenantId: string;
  readonly rawToken: string;
  readonly expiresAt: Date;
}

export interface AcceptInvitationCommand {
  readonly rawToken: string;
  readonly newPassword: string;
}
