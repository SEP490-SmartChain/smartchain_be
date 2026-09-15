export const STAFF_INVITATION_QUEUE = 'staff-invitation';
export const STAFF_INVITATION_JOB = 'send-invitation-email';

export interface StaffInvitationJob {
  readonly version: 1;
  readonly jobId: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly rawToken: string;
}
