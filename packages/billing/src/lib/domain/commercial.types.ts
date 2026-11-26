import type { AuthPrincipal } from '@orca/iam';

import type { PlanServiceLabels } from './plan-included-services';

export type CommercialActor = AuthPrincipal;
export interface PlanView {
  readonly id: string;
  readonly planId: string;
  readonly code: string;
  readonly name: string;
  readonly versionNo: number;
  readonly monthlyFeeVnd: string;
  readonly salesOrderAllowance: number;
  readonly warehouseAllowance: number;
  readonly storageAllowanceM3: string;
  readonly includedServiceLabels: PlanServiceLabels[];
  readonly agreementId: string | null;
  readonly agreementVersionRef: string | null;
  readonly requiresBusinessProfile: boolean;
  readonly depositRequiredVnd: string | null;
  readonly creditLimitVnd: string | null;
}
export interface SigningView {
  readonly canSignAsOrcaAdmin?: boolean;
  readonly canRestartSigning?: boolean;
  readonly id: string;
  readonly contractId: string;
  readonly status: string;
  readonly errorCode: string | null;
  readonly completedAt: string | null;
  readonly hasEvidence: boolean;
}
