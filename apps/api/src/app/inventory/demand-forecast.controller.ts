import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsUUID } from 'class-validator';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@orca/iam';
import { DemandForecastRunsService } from '@orca/inventory';
import {
  ApiErrorEnvelope,
  ApiAcceptedEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { requireTenantId } from '../common/http/require-tenant-id';
class DemandForecastRequestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') productId!: string;
  @ApiProperty({ enum: ['NORTH', 'CENTRAL', 'SOUTH'] })
  @IsIn(['NORTH', 'CENTRAL', 'SOUTH'])
  region!: 'NORTH' | 'CENTRAL' | 'SOUTH';
}
class ForecastPointDto {
  @ApiProperty({ format: 'date' }) date!: string;
  @ApiProperty({ minimum: 0 }) units!: number;
}
class MarketFactorDto {
  @ApiProperty() text!: string;
  @ApiProperty({ enum: ['UP', 'DOWN', 'NEUTRAL'] }) impact!: string;
}
class MarketSourceDto {
  @ApiProperty() title!: string;
  @ApiProperty({ format: 'uri' }) uri!: string;
}
class MarketInsightDto {
  @ApiProperty({ minimum: -50, maximum: 50 }) adjustmentPct!: number;
  @ApiProperty({ enum: ['WEB_SEARCH', 'KNOWLEDGE'] }) mode!: string;
  @ApiProperty() summary!: string;
  @ApiPropertyOptional() analysis?: string;
  @ApiProperty({ type: [MarketFactorDto] }) factors!: MarketFactorDto[];
  @ApiProperty({ type: [MarketSourceDto] }) sources!: MarketSourceDto[];
  @ApiProperty({
    nullable: true,
    description:
      'Google Search Suggestions HTML; must be displayed with the result',
  })
  searchSuggestionsHtml!: string | null;
}
class ForecastResultDto {
  @ApiProperty({
    enum: [
      'PREDICTED',
      'DISABLED',
      'INSUFFICIENT_DATA',
      'PROVIDER_UNAVAILABLE',
    ],
  })
  status!: string;
  @ApiPropertyOptional() modelVersion?: string;
  @ApiPropertyOptional({ enum: ['FORMULA_30D', 'WEEKDAY_TREND_V1'] })
  fallback?: string;
  @ApiPropertyOptional({ type: [ForecastPointDto] })
  history?: ForecastPointDto[];
  @ApiPropertyOptional({ type: [ForecastPointDto] })
  baseline?: ForecastPointDto[];
  @ApiPropertyOptional({ type: [ForecastPointDto] })
  forecast?: ForecastPointDto[];
  @ApiPropertyOptional({ type: MarketInsightDto }) market?: MarketInsightDto;
}
class ForecastRunDto {
  @ApiProperty({ format: 'uuid' }) jobId!: string;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ enum: ['NORTH', 'CENTRAL', 'SOUTH'] }) region!: string;
  @ApiProperty({
    enum: [
      'QUEUED',
      'RUNNING',
      'PREDICTED',
      'DISABLED',
      'INSUFFICIENT_DATA',
      'PROVIDER_UNAVAILABLE',
      'FAILED',
    ],
  })
  status!: string;
  @ApiProperty({ minimum: 1, maximum: 3 }) attempts!: number;
  @ApiProperty({ format: 'date' }) forecastStartDate!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: ForecastResultDto, nullable: true })
  result!: ForecastResultDto | null;
}
@ApiTags('inventory')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER')
@RequireOrcaAction('inventory.read')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Seller Owner access required')
@Controller('v1/inventory/demand-forecasts')
export class DemandForecastController {
  constructor(private readonly runs: DemandForecastRunsService) {}
  @Post()
  @HttpCode(202)
  @ApiOperation({
    summary:
      'Create or reuse the daily SKU/region forecast (20 combinations per seller/day)',
  })
  @ApiAcceptedEnvelope(ForecastRunDto)
  @ApiErrorEnvelope(429, 'Daily forecast limit reached')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() request: DemandForecastRequestDto,
  ) {
    return this.runs.create(buildOrcaContext(actor, 'inventory.read'), {
      tenantId: requireTenantId(actor),
      productId: request.productId,
      region: request.region,
    });
  }
  @Get()
  @ApiOperation({
    summary: 'Read the latest 100 persistent forecast runs for this seller',
  })
  @ApiOkEnvelope(ForecastRunDto, { isArray: true })
  list(@CurrentUser() actor: AuthPrincipal) {
    return this.runs.list(
      buildOrcaContext(actor, 'inventory.read'),
      requireTenantId(actor),
    );
  }
  @Get(':jobId')
  @ApiOperation({
    summary: 'Read a persistent forecast result or recover a pending enqueue',
  })
  @ApiOkEnvelope(ForecastRunDto)
  @ApiErrorEnvelope(404, 'Forecast not found')
  status(
    @CurrentUser() actor: AuthPrincipal,
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
  ) {
    return this.runs.get(
      buildOrcaContext(actor, 'inventory.read'),
      requireTenantId(actor),
      jobId,
    );
  }
  @Post(':jobId/retry')
  @HttpCode(202)
  @ApiOperation({
    summary:
      'Re-queue a FAILED or PROVIDER_UNAVAILABLE run under a new job id (max 3 attempts per day)',
  })
  @ApiAcceptedEnvelope(ForecastRunDto)
  @ApiErrorEnvelope(404, 'Forecast not found')
  @ApiErrorEnvelope(409, 'Forecast is not in a retryable state')
  @ApiErrorEnvelope(429, 'Forecast retry limit reached')
  retry(
    @CurrentUser() actor: AuthPrincipal,
    @Param('jobId', new ParseUUIDPipe({ version: '4' })) jobId: string,
  ) {
    return this.runs.retry(
      buildOrcaContext(actor, 'inventory.read'),
      requireTenantId(actor),
      jobId,
    );
  }
}
