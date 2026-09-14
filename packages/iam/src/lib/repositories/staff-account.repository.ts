import type {
  ChangeStaffAccountStatusCommand,
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
} from '../domain/staff-account.types';

export abstract class StaffAccountRepository {
  abstract list(
    tenantId: string,
    filter: StaffAccountListFilter,
  ): Promise<StaffAccountPage>;

  abstract changeStatus(
    command: ChangeStaffAccountStatusCommand,
  ): Promise<StaffAccount | null>;
}
