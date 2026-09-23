export const USER_PROFILE_UPDATED_EVENT_VERSION = '1.0';

export interface StaffProfileSnapshot {
  readonly fullName: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
}

/** Canonical contract shared by the profile update producer and audit consumer. */
export interface UserProfileUpdatedEventV1 {
  readonly version: '1.0';
  readonly actorUserId: string;
  readonly targetUserId: string;
  readonly before: StaffProfileSnapshot;
  readonly after: StaffProfileSnapshot;
  readonly updatedAt: string;
}
