import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser, type AuthPrincipal } from '@smartchain/iam';
import {
  CreateUploadDto,
  UploadService,
  type UploadResult,
} from '@smartchain/uploads';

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

@ApiTags('uploads')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'The account cannot upload for the requested purpose')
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
}
