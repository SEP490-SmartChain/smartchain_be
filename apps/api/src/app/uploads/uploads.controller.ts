import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { CurrentUser, type AuthPrincipal } from '@smartchain/iam';
import {
  type AvatarDownloadResult,
  CreateUploadDto,
  UploadService,
  type UploadResult,
} from '@smartchain/uploads';
import { i18nMessage } from '@smartchain/shared';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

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

class AvatarDownloadDto implements AvatarDownloadResult {
  @ApiProperty({ format: 'uri' }) downloadUrl!: string;
  @ApiProperty({ example: 900 }) expiresInSeconds!: number;
}

@ApiTags('uploads')
@ApiBearerAuth()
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
    return this.uploads.createUploadUrl({
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      actorRoles: actor.roles,
      purpose: input.purpose,
      fileName: input.fileName,
      contentType: input.contentType,
      fileSizeBytes: input.fileSizeBytes,
    });
  }

  @Post('avatar-url')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Create a short-lived read URL for a tenant avatar',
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
      objectKey: input.objectKey,
    });
  }
}
