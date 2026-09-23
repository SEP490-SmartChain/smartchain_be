import { Injectable } from '@nestjs/common';

import { ApplicationError } from '@smartchain/shared';

import { AuthClock } from '../adapters/auth-clock';
import type { AuthPrincipal } from '../domain/auth.types';
import type { WorkspaceSettings } from '../domain/workspace-settings.types';
import type { UpdateWorkspaceSettingsDto } from '../dto/workspace-settings.dto';
import { WorkspaceSettingsRepository } from '../repositories/workspace-settings.repository';

@Injectable()
export class WorkspaceSettingsService {
  constructor(
    private readonly repository: WorkspaceSettingsRepository,
    private readonly clock: AuthClock,
  ) {}

  async get(actor: AuthPrincipal): Promise<WorkspaceSettings> {
    const settings = await this.repository.get(this.tenantId(actor));
    if (!settings) throw this.notFound();
    return settings;
  }

  async update(
    actor: AuthPrincipal,
    dto: UpdateWorkspaceSettingsDto,
  ): Promise<WorkspaceSettings> {
    const tenantId = this.tenantId(actor);
    const logoKey = this.validateLogoKey(tenantId, dto.logoKey);
    const settings = await this.repository.update({
      tenantId,
      actorUserId: actor.userId,
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(logoKey !== undefined ? { logoKey } : {}),
      updatedAt: this.clock.now(),
    });
    if (!settings) throw this.notFound();
    return settings;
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

  private validateLogoKey(
    tenantId: string,
    logoKey: string | null | undefined,
  ): string | null | undefined {
    if (logoKey === undefined || logoKey === null) return logoKey;
    const prefix = `tenants/${tenantId}/workspace/logo/`;
    const fileName = logoKey.startsWith(prefix)
      ? logoKey.slice(prefix.length)
      : '';
    if (fileName.length > 0 && !fileName.includes('/')) return logoKey;
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'IAM.WORKSPACE_LOGO_INVALID',
      message:
        'Workspace logo must reference an uploaded logo for this tenant.',
      messageKey: 'iam.workspaceLogoInvalid',
    });
  }

  private notFound(): ApplicationError {
    return new ApplicationError({
      category: 'NOT_FOUND',
      code: 'IAM.TENANT_NOT_FOUND',
      message: 'Workspace was not found.',
      messageKey: 'iam.workspaceNotFound',
    });
  }
}
