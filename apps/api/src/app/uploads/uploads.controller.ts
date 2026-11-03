import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import {
  AuthenticatedOnly,
  CurrentUser,
  decideRoles,
  TENANT_WORKSPACE_ADMIN_ROLES,
  type AuthPrincipal,
  type AuthRole,
} from '@orca/iam';
import {
  type AvatarDownloadResult,
  CreateUploadDto,
  UploadService,
  uploadPurposeForbidden,
  type UploadPurpose,
  type UploadResult,
  type WorkspaceLogoDownloadResult,
} from '@orca/uploads';
import { i18nMessage } from '@orca/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

/**
 * Purpose → central-policy role set. The approved §2 matrix has no
 * workspace-settings or TENANT-scoped reconciliation action, so the policy
 * layer owns the narrowest approved role sets (AUTH-P2-05 R1/R2). AVATAR needs
 * no role: any authenticated user may request their own avatar upload.
 */
// `null` = closed for everyone. Not `[]`: decideRoles treats an empty list as
// "any authenticated principal" (that is how AVATAR works).
const UPLOAD_PURPOSE_ROLES: Readonly<
  Record<UploadPurpose, readonly AuthRole[] | null>
> = {
  AVATAR: [],
  WORKSPACE_LOGO: TENANT_WORKSPACE_ADMIN_ROLES,
  // No approved TENANT-scoped reconciliation action: reconciliation belongs to
  // ORCA_ACCOUNTANT (PLATFORM). Closed until an action/UC is agreed.
  RECONCILIATION: null,
};

function assertPurposeAuthorized(
  actor: AuthPrincipal,
  purpose: UploadPurpose,
): void {
  const roles = UPLOAD_PURPOSE_ROLES[purpose];
  if (roles === null || !decideRoles(actor, roles).allowed) {
    throw uploadPurposeForbidden();
  }
}

class UploadHeadersDto {
  @ApiProperty({ example: 'image/webp' })
  'Content-Type'!: string;
}

class UploadDto implements UploadResult {
  @ApiProperty({ enum: ['PUT'] }) method!: 'PUT';
  @ApiProperty({ format: 'uri' }) uploadUrl!: string;
  @ApiProperty({
    example: 'tenants/<tenant-id>/users/<user-id>/avatars/<file>',
  })
  objectKey!: string;
  @ApiProperty({ example: 900 }) expiresInSeconds!: number;
  @ApiProperty({ type: UploadHeadersDto })
  headers!: Readonly<Record<'Content-Type', string>>;
}

class WorkspaceLogoDownloadRequestDto {
  @ApiProperty({
    example: 'tenants/<tenant-id>/workspace/logo/<file>',
  })
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(1024, {
    message: i18nMessage('validation.maxLength', { max: 1024 }),
  })
  objectKey!: string;
}

class AvatarDownloadRequestDto {
  @ApiProperty({
    example: 'tenants/<tenant-id>/users/<user-id>/avatars/<file>',
  })
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(1024, {
    message: i18nMessage('validation.maxLength', { max: 1024 }),
  })
  objectKey!: string;
}

class WorkspaceLogoDownloadDto implements WorkspaceLogoDownloadResult {
  @ApiProperty({ format: 'uri' }) downloadUrl!: string;
  @ApiProperty({ example: 900 }) expiresInSeconds!: number;
}

class AvatarDownloadDto implements AvatarDownloadResult {
  @ApiProperty({ format: 'uri' }) downloadUrl!: string;
  @ApiProperty({ example: 900 }) expiresInSeconds!: number;
}

@ApiTags('uploads')
@ApiBearerAuth()
@AuthenticatedOnly()
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'The requested upload operation or object is forbidden')
@Controller('v1/uploads')
export class UploadsController {
  constructor(private readonly uploads: UploadService) {}

  @Post('presign')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Create a purpose-scoped presigned URL for a direct file upload',
  })
  @ApiOkEnvelope(UploadDto, {
    description: 'Short-lived PUT URL for direct upload to object storage',
  })
  @ApiErrorEnvelope(400, 'Invalid purpose, file name, type, or size')
  @ApiErrorEnvelope(429, 'Presigned upload request limit exceeded')
  @ApiErrorEnvelope(503, 'Object storage is temporarily unavailable')
  createUploadUrl(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: CreateUploadDto,
  ): Promise<UploadResult> {
    assertPurposeAuthorized(actor, input.purpose);

    return this.uploads.createUploadUrl({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      purpose: input.purpose,
      fileName: input.fileName,
      contentType: input.contentType,
      fileSizeBytes: input.fileSizeBytes,
    });
  }

  @Post('workspace-logo-url')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Create a short-lived read URL for the current workspace logo',
  })
  @ApiOkEnvelope(WorkspaceLogoDownloadDto, {
    description: 'Short-lived GET URL for a private workspace logo object',
  })
  @ApiErrorEnvelope(400, 'Invalid workspace logo object key')
  @ApiErrorEnvelope(503, 'Object storage is temporarily unavailable')
  createWorkspaceLogoDownloadUrl(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: WorkspaceLogoDownloadRequestDto,
  ): Promise<WorkspaceLogoDownloadResult> {
    assertPurposeAuthorized(actor, 'WORKSPACE_LOGO');

    return this.uploads.createWorkspaceLogoDownloadUrl({
      tenantId: actor.tenantId,
      objectKey: input.objectKey,
    });
  }

  @Post('avatar-url')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Create a short-lived read URL for a tenant avatar or own platform avatar',
  })
  @ApiOkEnvelope(AvatarDownloadDto, {
    description: 'Short-lived GET URL for a private avatar object',
  })
  @ApiErrorEnvelope(400, 'Invalid avatar object key')
  @ApiErrorEnvelope(503, 'Object storage is temporarily unavailable')
  createAvatarDownloadUrl(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: AvatarDownloadRequestDto,
  ): Promise<AvatarDownloadResult> {
    return this.uploads.createAvatarDownloadUrl({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      objectKey: input.objectKey,
    });
  }
}
