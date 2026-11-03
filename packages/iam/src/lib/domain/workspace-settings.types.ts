export interface WorkspaceSettings {
  readonly tenantId: string;
  readonly name: string;
  readonly logoKey: string | null;
  readonly updatedAt: Date;
}

export interface UpdateWorkspaceSettingsCommand {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly name?: string;
  readonly logoKey?: string | null;
  readonly updatedAt: Date;
}

export const WORKSPACE_UPDATED_EVENT_VERSION = '1.0';

export interface WorkspaceUpdatedEventV1 {
  readonly version: '1.0';
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly before: Readonly<{ name: string; logoKey: string | null }>;
  readonly after: Readonly<{ name: string; logoKey: string | null }>;
  readonly timestamp: string;
}
