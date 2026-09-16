import type { StaffInvitationJob } from '../domain/staff-invitation.types';

export abstract class StaffInvitationQueuePort {
  abstract enqueue(job: StaffInvitationJob): Promise<void>;
}
