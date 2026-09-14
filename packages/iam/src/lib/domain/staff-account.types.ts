import type { AuthRole } from './auth.types';

export const STAFF_ACCOUNT_STATUSES = ['ACTIVE', 'LOCKED'] as const;
export type StaffAccountStatus = (typeof STAFF_ACCOUNT_STATUSES)[number];

export interface StaffAccount {
  readonly userId: string;
  readonly fullName: string;
  readonly email: string;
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
  readonly status: StaffAccountStatus;
  readonly changedAt: Date;
}

export interface CreateStaffAccountCommand {
  readonly tenantId: string;
  readonly email: string;
  readonly fullName: string;
  readonly roleCode: string;
  readonly invitedBy: string;
  readonly createdAt: Date;
}

export interface StaffInvitationToken {
  readonly userId: string;
  readonly tenantId: string;
  readonly rawToken: string;
  readonly expiresAt: Date;
}

export interface CreateStaffAccountCommand {
  readonly tenantId: string;
  readonly email: string;
  readonly fullName: string;
  readonly roleCode: string;
  readonly invitedBy: string;
  readonly createdAt: Date;
}

export interface StaffInvitationToken {
  readonly userId: string;
  readonly tenantId: string;
  readonly rawToken: string;
  readonly expiresAt: Date;
}
