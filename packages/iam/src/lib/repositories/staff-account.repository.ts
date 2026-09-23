import type {
  ChangeStaffAccountStatusCommand,
  CreateStaffAccountCommand,
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
  UpdateStaffProfileCommand,
} from '../domain/staff-account.types';

export interface ConsumeInvitationCommand {
  readonly rawToken: string;
  readonly passwordHash: string;
  readonly acceptedAt: Date;
}

export abstract class StaffAccountRepository {
  abstract list(
    tenantId: string,
    filter: StaffAccountListFilter,
  ): Promise<StaffAccountPage>;

  abstract changeStatus(
    command: ChangeStaffAccountStatusCommand,
  ): Promise<StaffAccount | null>;

  abstract count(tenantId: string): Promise<number>;

  abstract create(
    command: CreateStaffAccountCommand,
    maxQuota: number,
  ): Promise<StaffAccount>;

  abstract updateProfile(
    command: UpdateStaffProfileCommand,
  ): Promise<StaffAccount | null>;

  /**
   *  Consume INVITATION token in a single transaction.
   * - Hash token → find UserToken with type INVITATION and matching hash
   * - Validate: not expired, not used (usedAt IS NULL)
   * - Set user.passwordHash, user.status = ACTIVE, token.usedAt = acceptedAt
   * - Returns activated StaffAccount or null if token invalid/expired/used
   */
  abstract acceptInvitation(
    command: ConsumeInvitationCommand,
  ): Promise<StaffAccount | null>;
}
