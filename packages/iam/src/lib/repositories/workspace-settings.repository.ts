import type {
  UpdateWorkspaceSettingsCommand,
  WorkspaceSettings,
} from '../domain/workspace-settings.types';

export abstract class WorkspaceSettingsRepository {
  abstract get(tenantId: string): Promise<WorkspaceSettings | null>;
  abstract update(
    command: UpdateWorkspaceSettingsCommand,
  ): Promise<WorkspaceSettings | null>;
}
