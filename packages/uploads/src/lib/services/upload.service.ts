import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';

import { Injectable } from '@nestjs/common';

import { ApplicationError } from '@smartchain/shared';

import {
  invalidUploadSize,
  tenantUploadRequired,
  unsupportedUploadType,
  uploadObjectForbidden,
  uploadPurposeForbidden,
  uploadRateLimited,
  uploadStorageUnavailable,
} from '../domain/upload.errors';
import {
  AVATAR_UPLOAD_MAX_BYTES,
  type AvatarDownloadResult,
  type CreateAvatarDownloadCommand,
  type CreateUploadCommand,
  type CreateWorkspaceLogoDownloadCommand,
  RECONCILIATION_UPLOAD_MAX_BYTES,
  WORKSPACE_LOGO_UPLOAD_MAX_BYTES,
  type UploadContentType,
  type UploadPurpose,
  type UploadResult,
  type WorkspaceLogoDownloadResult,
} from '../domain/upload.types';
import { UploadRateLimiter } from '../ports/upload-rate-limiter.port';
import { UploadSigner } from '../ports/upload-signer.port';

interface UploadPolicy {
  readonly maxBytes: number;
  readonly extensionsByContentType: Partial<
    Readonly<Record<UploadContentType, readonly string[]>>
  >;
}

const UPLOAD_POLICIES: Readonly<Record<UploadPurpose, UploadPolicy>> = {
  AVATAR: {
    maxBytes: AVATAR_UPLOAD_MAX_BYTES,
    extensionsByContentType: {
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/png': ['.png'],
      'image/webp': ['.webp'],
    },
  },
  WORKSPACE_LOGO: {
    maxBytes: WORKSPACE_LOGO_UPLOAD_MAX_BYTES,
    extensionsByContentType: {
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/png': ['.png'],
      'image/webp': ['.webp'],
    },
  },
  RECONCILIATION: {
    maxBytes: RECONCILIATION_UPLOAD_MAX_BYTES,
    extensionsByContentType: {
      'text/csv': ['.csv'],
      'application/vnd.ms-excel': ['.xls'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [
        '.xlsx',
      ],
    },
  },
};

function safeFileName(fileName: string): string {
  const baseName = fileName.split(/[\\/]/).at(-1) ?? '';
  const normalized = baseName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');

  return normalized.slice(-120);
}

function assertPurposeAuthorized(command: CreateUploadCommand): void {
  const authorized =
    command.purpose === 'AVATAR' ||
    (command.purpose === 'WORKSPACE_LOGO' &&
      command.actorRoles.includes('TENANT_ADMIN')) ||
    (command.purpose === 'RECONCILIATION' &&
      command.actorRoles.some((role) =>
        ['TENANT_ADMIN', 'ACCOUNTANT'].includes(role),
      ));
  if (!authorized) {
    throw uploadPurposeForbidden();
  }
}

function buildObjectKey(
  command: CreateUploadCommand & { tenantId: string },
  fileName: string,
): string {
  const prefix =
    command.purpose === 'AVATAR'
      ? ['tenants', command.tenantId, 'users', command.actorUserId, 'avatars']
      : command.purpose === 'WORKSPACE_LOGO'
        ? ['tenants', command.tenantId, 'workspace', 'logo']
        : ['tenants', command.tenantId, 'reconciliation', 'uploads'];

  return [...prefix, `${randomUUID()}-${fileName}`].join('/');
}

@Injectable()
export class UploadService {
  constructor(
    private readonly signer: UploadSigner,
    private readonly rateLimiter: UploadRateLimiter,
  ) {}

  async createUploadUrl(command: CreateUploadCommand): Promise<UploadResult> {
    if (command.tenantId === null) throw tenantUploadRequired();
    assertPurposeAuthorized(command);

    const policy = UPLOAD_POLICIES[command.purpose];
    if (
      !Number.isInteger(command.fileSizeBytes) ||
      command.fileSizeBytes < 1 ||
      command.fileSizeBytes > policy.maxBytes
    ) {
      throw invalidUploadSize();
    }

    const fileName = safeFileName(command.fileName);
    const extension = extname(fileName).toLowerCase();
    const allowedExtensions = policy.extensionsByContentType[
      command.contentType
    ] as readonly string[] | undefined;
    if (!allowedExtensions?.includes(extension)) {
      throw unsupportedUploadType();
    }

    const rateLimit = await this.rateLimiter.consume(
      command.tenantId,
      command.actorUserId,
    );
    if (!rateLimit.isAllowed) {
      throw uploadRateLimited(rateLimit.retryAfterSeconds);
    }

    const objectKey = buildObjectKey(
      { ...command, tenantId: command.tenantId },
      fileName,
    );

    try {
      const signed = await this.signer.signUpload({
        objectKey,
        contentType: command.contentType,
      });

      return {
        method: 'PUT',
        uploadUrl: signed.uploadUrl,
        objectKey,
        expiresInSeconds: signed.expiresInSeconds,
        headers: { 'Content-Type': command.contentType },
      };
    } catch (error) {
      throw uploadStorageUnavailable(error);
    }
  }

  async createWorkspaceLogoDownloadUrl(
    command: CreateWorkspaceLogoDownloadCommand,
  ): Promise<WorkspaceLogoDownloadResult> {
    if (command.tenantId === null) throw tenantUploadRequired();
    if (!command.actorRoles.includes('TENANT_ADMIN')) {
      throw uploadPurposeForbidden();
    }

    const prefix = `tenants/${command.tenantId}/workspace/logo/`;
    const fileName = command.objectKey.startsWith(prefix)
      ? command.objectKey.slice(prefix.length)
      : '';
    if (fileName.length === 0 || fileName.includes('/')) {
      throw uploadObjectForbidden();
    }

    try {
      return await this.signer.signDownload(command.objectKey);
    } catch (error) {
      throw uploadStorageUnavailable(error);
    }
  }

  async createAvatarDownloadUrl(
    command: CreateAvatarDownloadCommand,
  ): Promise<AvatarDownloadResult> {
    if (command.tenantId === null) throw tenantUploadRequired();

    const escapedTenantId = command.tenantId.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    );
    const avatarObjectPattern = new RegExp(
      `^tenants/${escapedTenantId}/users/[^/]+/avatars/[^/]+$`,
    );
    if (!avatarObjectPattern.test(command.objectKey)) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'UPLOAD.OBJECT_FORBIDDEN',
        message:
          'The requested upload object is outside this tenant avatar scope.',
        messageKey: 'upload.purposeForbidden',
      });
    }

    try {
      return await this.signer.signDownload(command.objectKey);
    } catch (error) {
      throw uploadStorageUnavailable(error);
    }
  }
}
