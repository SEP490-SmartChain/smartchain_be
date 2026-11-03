import 'reflect-metadata';

import type { AuthClock } from '../adapters/auth-clock';
import type { AuthPrincipal } from '../domain/auth.types';
import type { WorkspaceSettingsRepository } from '../repositories/workspace-settings.repository';
import { WorkspaceSettingsService } from './workspace-settings.service';

const tenantId = '00000000-0000-4000-8000-000000000001';
const now = new Date('2026-09-22T00:00:00.000Z');
const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000002',
  tenantId,
  sessionId: 'session-1',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: null,
  avatarUrl: null,
  roles: ['TENANT_ADMIN'],
  permissions: [],
};

function harness() {
  const repository: jest.Mocked<WorkspaceSettingsRepository> = {
    get: jest.fn(),
    update: jest.fn(),
  };
  const clock = { now: jest.fn(() => now) } as unknown as AuthClock;
  return {
    repository,
    service: new WorkspaceSettingsService(repository, clock),
  };
}

describe('WorkspaceSettingsService', () => {
  it('loads settings within the authenticated tenant', async () => {
    const h = harness();
    h.repository.get.mockResolvedValue({
      tenantId,
      name: 'ABC Logistics',
      logoKey: null,
      updatedAt: now,
    });

    await expect(h.service.get(admin)).resolves.toMatchObject({
      tenantId,
      name: 'ABC Logistics',
    });
    expect(h.repository.get).toHaveBeenCalledWith(tenantId);
  });

  it('updates a trimmed name and a tenant-owned logo key', async () => {
    const h = harness();
    const logoKey = `tenants/${tenantId}/workspace/logo/logo.webp`;
    h.repository.update.mockResolvedValue({
      tenantId,
      name: 'Updated Workspace',
      logoKey,
      updatedAt: now,
    });

    await h.service.update(admin, {
      name: ' Updated Workspace ',
      logoKey,
    });

    expect(h.repository.update).toHaveBeenCalledWith({
      tenantId,
      actorUserId: admin.userId,
      name: 'Updated Workspace',
      logoKey,
      updatedAt: now,
    });
  });

  it('rejects a cross-tenant logo key before persistence', async () => {
    const h = harness();

    await expect(
      h.service.update(admin, {
        logoKey:
          'tenants/00000000-0000-4000-8000-000000000099/workspace/logo/logo.webp',
      }),
    ).rejects.toMatchObject({ code: 'IAM.WORKSPACE_LOGO_INVALID' });
    expect(h.repository.update).not.toHaveBeenCalled();
  });

  it('rejects a platform identity without a tenant', async () => {
    const h = harness();

    await expect(
      h.service.get({ ...admin, tenantId: null, roles: ['SUPER_ADMIN'] }),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(h.repository.get).not.toHaveBeenCalled();
  });
});
