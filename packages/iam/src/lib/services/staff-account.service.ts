import { Injectable } from '@nestjs/common';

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
  ) {}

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
