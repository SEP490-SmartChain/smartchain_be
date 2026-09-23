import 'reflect-metadata';

import { ApplicationError } from '@smartchain/shared';

import {
  AVATAR_UPLOAD_MAX_BYTES,
  RECONCILIATION_UPLOAD_MAX_BYTES,
} from '../domain/upload.types';
import {
  UploadRateLimiter,
  type UploadRateLimitDecision,
} from '../ports/upload-rate-limiter.port';
import {
  UploadSigner,
  type SignedDownload,
  type SignedUpload,
  type SignUploadInput,
} from '../ports/upload-signer.port';
import { UploadService } from './upload.service';

class StubUploadSigner extends UploadSigner {
  override signUpload = jest.fn<Promise<SignedUpload>, [SignUploadInput]>();
  override signDownload = jest.fn<Promise<SignedDownload>, [string]>();
}

class StubUploadRateLimiter extends UploadRateLimiter {
  override consume = jest.fn<
    Promise<UploadRateLimitDecision>,
    [string, string]
  >();
}

const avatarCommand = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  actorUserId: '00000000-0000-4000-8000-000000000002',
  actorRoles: ['DISPATCHER'],
  purpose: 'AVATAR' as const,
  fileName: 'ảnh đại diện.webp',
  contentType: 'image/webp' as const,
  fileSizeBytes: 1024,
};

const reconciliationCommand = {
  ...avatarCommand,
  actorRoles: ['ACCOUNTANT'],
  purpose: 'RECONCILIATION' as const,
  fileName: 'đối soát tháng 09.xlsx',
  contentType:
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const,
};

const workspaceLogoCommand = {
  ...avatarCommand,
  actorRoles: ['TENANT_ADMIN'],
  purpose: 'WORKSPACE_LOGO' as const,
  fileName: 'workspace-logo.png',
  contentType: 'image/png' as const,
};

describe('UploadService.createUploadUrl', () => {
  let signer: StubUploadSigner;
  let rateLimiter: StubUploadRateLimiter;
  let service: UploadService;

  beforeEach(() => {
    signer = new StubUploadSigner();
    signer.signUpload.mockResolvedValue({
      uploadUrl: 'http://localhost:9000/bucket/signed',
      expiresInSeconds: 900,
    });
    signer.signDownload.mockResolvedValue({
      downloadUrl: 'http://localhost:9000/bucket/logo?signature=test',
      expiresInSeconds: 900,
    });
    rateLimiter = new StubUploadRateLimiter();
    rateLimiter.consume.mockResolvedValue({
      isAllowed: true,
      retryAfterSeconds: 60,
    });
    service = new UploadService(signer, rateLimiter);
  });

  it('allows an authenticated tenant user to upload an avatar', async () => {
    const result = await service.createUploadUrl(avatarCommand);

    expect(result.objectKey).toMatch(
      /^tenants\/00000000-0000-4000-8000-000000000001\/users\/00000000-0000-4000-8000-000000000002\/avatars\/[0-9a-f-]+-anh-dai-dien\.webp$/,
    );
    expect(signer.signUpload).toHaveBeenCalledWith({
      objectKey: result.objectKey,
      contentType: 'image/webp',
    });
  });

  it('keeps reconciliation uploads tenant-scoped and role-restricted', async () => {
    const result = await service.createUploadUrl(reconciliationCommand);

    expect(result.objectKey).toMatch(
      /^tenants\/00000000-0000-4000-8000-000000000001\/reconciliation\/uploads\/[0-9a-f-]+-doi-soat-thang-09\.xlsx$/,
    );
    await expect(
      service.createUploadUrl({
        ...reconciliationCommand,
        actorRoles: ['DISPATCHER'],
      }),
    ).rejects.toMatchObject({
      code: 'UPLOAD.PURPOSE_FORBIDDEN',
      category: 'AUTHORIZATION',
    });
  });

  it('keeps workspace logo uploads tenant-scoped and Tenant Admin only', async () => {
    const result = await service.createUploadUrl(workspaceLogoCommand);

    expect(result.objectKey).toMatch(
      /^tenants\/00000000-0000-4000-8000-000000000001\/workspace\/logo\/[0-9a-f-]+-workspace-logo\.png$/,
    );
    await expect(
      service.createUploadUrl({
        ...workspaceLogoCommand,
        actorRoles: ['DISPATCHER'],
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.PURPOSE_FORBIDDEN' });
    await expect(
      service.createUploadUrl({
        ...workspaceLogoCommand,
        actorRoles: ['ACCOUNTANT'],
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.PURPOSE_FORBIDDEN' });
  });

  it('signs reads only for a logo owned by the current tenant', async () => {
    const objectKey = `tenants/${workspaceLogoCommand.tenantId}/workspace/logo/logo.png`;

    await expect(
      service.createWorkspaceLogoDownloadUrl({
        tenantId: workspaceLogoCommand.tenantId,
        actorRoles: ['TENANT_ADMIN'],
        objectKey,
      }),
    ).resolves.toMatchObject({ expiresInSeconds: 900 });
    expect(signer.signDownload).toHaveBeenCalledWith(objectKey);

    await expect(
      service.createWorkspaceLogoDownloadUrl({
        tenantId: workspaceLogoCommand.tenantId,
        actorRoles: ['TENANT_ADMIN'],
        objectKey:
          'tenants/00000000-0000-4000-8000-000000000099/workspace/logo/logo.png',
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.OBJECT_FORBIDDEN' });

    await expect(
      service.createWorkspaceLogoDownloadUrl({
        tenantId: workspaceLogoCommand.tenantId,
        actorRoles: ['ACCOUNTANT'],
        objectKey,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.PURPOSE_FORBIDDEN' });
  });

  it('rejects a platform identity without a tenant before signing', async () => {
    await expect(
      service.createUploadUrl({ ...avatarCommand, tenantId: null }),
    ).rejects.toMatchObject({
      code: 'UPLOAD.TENANT_REQUIRED',
      category: 'AUTHORIZATION',
    });
    expect(signer.signUpload).not.toHaveBeenCalled();
  });

  it('rejects content types or extensions outside the purpose policy', async () => {
    await expect(
      service.createUploadUrl({
        ...avatarCommand,
        fileName: 'avatar.csv',
        contentType: 'text/csv',
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.UNSUPPORTED_TYPE' });
    await expect(
      service.createUploadUrl({
        ...avatarCommand,
        fileName: 'avatar.png',
        contentType: 'image/jpeg',
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.UNSUPPORTED_TYPE' });
  });

  it('enforces purpose-specific size limits', async () => {
    await expect(
      service.createUploadUrl({
        ...avatarCommand,
        fileSizeBytes: AVATAR_UPLOAD_MAX_BYTES + 1,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.INVALID_SIZE' });
    await expect(
      service.createUploadUrl({
        ...reconciliationCommand,
        fileSizeBytes: RECONCILIATION_UPLOAD_MAX_BYTES + 1,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.INVALID_SIZE' });
  });

  it('rejects with retry metadata when the account exceeds its quota', async () => {
    rateLimiter.consume.mockResolvedValue({
      isAllowed: false,
      retryAfterSeconds: 37,
    });

    await expect(service.createUploadUrl(avatarCommand)).rejects.toMatchObject({
      code: 'UPLOAD.PRESIGN_RATE_LIMITED',
      category: 'RATE_LIMIT',
      details: { retryAfter: 37 },
    });
    expect(signer.signUpload).not.toHaveBeenCalled();
  });

  it('maps signer failures to a retryable storage error', async () => {
    signer.signUpload.mockRejectedValue(new Error('secret details'));

    const promise = service.createUploadUrl(avatarCommand);
    await expect(promise).rejects.toBeInstanceOf(ApplicationError);
    await expect(promise).rejects.toMatchObject({
      code: 'UPLOAD.STORAGE_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
      retryable: true,
    });
  });
});

describe('UploadService.createAvatarDownloadUrl', () => {
  it('signs only avatar objects belonging to the authenticated tenant', async () => {
    const signer = new StubUploadSigner();
    signer.signDownload.mockResolvedValue({
      downloadUrl: 'http://localhost:9000/private-avatar?signature=test',
      expiresInSeconds: 900,
    });
    const service = new UploadService(signer, new StubUploadRateLimiter());
    const objectKey =
      'tenants/00000000-0000-4000-8000-000000000001/users/user-1/avatars/avatar.webp';

    await expect(
      service.createAvatarDownloadUrl({
        tenantId: '00000000-0000-4000-8000-000000000001',
        objectKey,
      }),
    ).resolves.toMatchObject({ expiresInSeconds: 900 });
    expect(signer.signDownload).toHaveBeenCalledWith(objectKey);

    await expect(
      service.createAvatarDownloadUrl({
        tenantId: '00000000-0000-4000-8000-000000000009',
        objectKey,
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.OBJECT_FORBIDDEN' });
  });

  it('maps signer failures to the stable storage error', async () => {
    const signer = new StubUploadSigner();
    signer.signDownload.mockRejectedValue(new Error('S3 unavailable'));
    const service = new UploadService(signer, new StubUploadRateLimiter());

    await expect(
      service.createAvatarDownloadUrl({
        tenantId: '00000000-0000-4000-8000-000000000001',
        objectKey:
          'tenants/00000000-0000-4000-8000-000000000001/users/user-1/avatars/avatar.webp',
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.STORAGE_UNAVAILABLE' });
  });
});
