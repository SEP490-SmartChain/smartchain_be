import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';

import {
  API_KEY_SCOPES,
  ApiKeyListQueryDto,
  ApiKeyManagementService,
  CreateApiKeyDto,
  CurrentUser,
  RequireAction,
  type ApiKeyPage,
  type ApiKeyScope,
  type ApiKeyStatus,
  type ApiKeySummary,
  type AuthPrincipal,
  type IssuedApiKeyResult,
} from '@smartchain/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

const API_KEY_STATUSES: readonly ApiKeyStatus[] = [
  'ACTIVE',
  'REVOKED',
  'EXPIRED',
];

class ApiKeyDto implements ApiKeySummary {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({
    description:
      'Public key identifier; issued keys use orca_, existing sck_ keys remain valid',
  })
  keyPrefix!: string;
  @ApiProperty({ enum: API_KEY_SCOPES, isArray: true })
  scopes!: readonly ApiKeyScope[];
  @ApiProperty({ enum: API_KEY_STATUSES }) status!: ApiKeyStatus;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  expiresAt!: Date | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  lastUsedAt!: Date | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  revokedAt!: Date | null;
}

class IssuedApiKeyDto implements IssuedApiKeyResult {
  @ApiProperty({ type: ApiKeyDto }) apiKey!: ApiKeyDto;
  @ApiProperty({
    description: 'Full key, returned only in this response; store it now',
  })
  rawKey!: string;
}

/**
 * SELLER_OWNER quản lý API key cho Sales Channel System (ERP/POS/website) gọi
 * `POST /v1/ingest/products`. Key đầy đủ chỉ xuất hiện ở response tạo key.
 */
@ApiTags('identity-access')
@ApiBearerAuth()
@ApiErrorEnvelope(400, 'Invalid request data')
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'Seller Owner access is required')
@Controller('v1/iam/api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeys: ApiKeyManagementService) {}

  @Post()
  @RequireAction('apikey.manage')
  @HttpCode(201)
  @ApiOperation({ summary: 'Issue an API key for a sales channel system' })
  @ApiCreatedEnvelope(
    IssuedApiKeyDto,
    'API key issued; the raw key is shown only once',
  )
  issue(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: CreateApiKeyDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<IssuedApiKeyResult> {
    response.setHeader('Cache-Control', 'no-store');
    return this.apiKeys.issueKey(actor, input);
  }

  @Get()
  @RequireAction('apikey.read')
  @ApiOperation({ summary: 'List API keys of the current workspace' })
  @ApiPaginatedEnvelope(ApiKeyDto, 'API keys, newest first')
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ApiKeyListQueryDto,
  ): Promise<ApiKeyPage> {
    return this.apiKeys.listKeys(actor, query);
  }

  @Post(':id/revoke')
  @RequireAction('apikey.manage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Revoke an API key immediately' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(ApiKeyDto, { description: 'Revoked API key' })
  @ApiErrorEnvelope(404, 'API key not found in this workspace')
  @ApiErrorEnvelope(409, 'API key has already been revoked')
  revoke(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<ApiKeySummary> {
    return this.apiKeys.revokeKey(actor, id);
  }
}
