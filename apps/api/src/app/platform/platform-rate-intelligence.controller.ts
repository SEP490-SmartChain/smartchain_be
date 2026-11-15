import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  Param,
  Patch,
  UploadedFile,
  UseInterceptors,
  ForbiddenException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { RatingCatalogueService } from '@orca/catalog';
import type { OrcaPlatformRlsContext } from '@orca/db';
import {
  CurrentUser,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  RateCsvPreviewDto,
  RateIntelligenceService,
  RateCollectionQueueService,
  CreateRateCollectionScenarioDto,
  UpdateRateCollectionScenarioDto,
  UpdateRateCollectionScenarioStatusDto,
  RateCollectionRunDto,
  RateSnapshotListQueryDto,
  type RateImportServiceOption,
} from '@orca/platform';

interface UploadedCsv {
  buffer: Uint8Array;
  originalname: string;
  mimetype: string;
}

@ApiTags('Platform - Rate intelligence')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN', 'ORCA_ACCOUNTANT')
@Controller('v1/platform/rate-intelligence')
export class PlatformRateIntelligenceController {
  constructor(
    private readonly intelligence: RateIntelligenceService,
    private readonly catalogue: RatingCatalogueService,
    private readonly collectionQueue: RateCollectionQueueService,
  ) {}

  private context(
    actor: AuthPrincipal,
    action: OrcaPlatformRlsContext['action'],
  ) {
    const context = buildOrcaContext(actor, action);
    if (context.actorScope !== 'PLATFORM') throw new ForbiddenException();
    return context;
  }

  private async serviceOptions(context: OrcaPlatformRlsContext) {
    const services = await this.catalogue.services({
      ...context,
      action: 'carrier.read',
    });
    return services.map<RateImportServiceOption>((service) => ({
      id: service.id,
      carrierId: service.carrierId,
      carrierCode: service.carrier.code,
      serviceCode: service.code,
      active: true,
    }));
  }

  private csv(file: UploadedCsv | undefined): string {
    if (!file || !file.buffer.length)
      throw new BadRequestException('CSV file is required.');
    if (!file.originalname.toLowerCase().endsWith('.csv'))
      throw new BadRequestException('Only .csv files are accepted.');
    if (file.buffer.includes(0))
      throw new BadRequestException('CSV must be UTF-8 text.');
    return Buffer.from(file.buffer).toString('utf8');
  }

  private formInput(
    carrierCode: unknown,
    isSample: unknown,
    csv: string,
  ): RateCsvPreviewDto {
    if (
      typeof carrierCode !== 'string' ||
      !/^[A-Za-z0-9_-]{2,30}$/.test(carrierCode)
    )
      throw new BadRequestException('A valid carrierCode is required.');
    if (isSample !== undefined && isSample !== 'true' && isSample !== 'false')
      throw new BadRequestException('isSample must be true or false.');
    return {
      csv,
      carrierCode: carrierCode.toUpperCase(),
      isSample: isSample !== 'false',
    };
  }

  @Get('jobs')
  @ApiOperation({
    summary: 'List immutable carrier rate collection/import jobs',
  })
  jobs(@CurrentUser() actor: AuthPrincipal) {
    return this.intelligence.listJobs(
      this.context(actor, 'carrier_purchase.read'),
    );
  }

  @Get('scenarios')
  scenarios(
    @CurrentUser() actor: AuthPrincipal,
    @Query('carrierId') carrierId?: string,
  ) {
    return this.intelligence.listScenarios(
      this.context(actor, 'carrier_purchase.read'),
      carrierId,
    );
  }

  @Post('scenarios')
  createScenario(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: CreateRateCollectionScenarioDto,
  ) {
    return this.intelligence.createScenario(
      this.context(actor, 'carrier_purchase.create'),
      body,
    );
  }

  @Post('scenarios/:id')
  updateScenario(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: UpdateRateCollectionScenarioDto,
  ) {
    return this.intelligence.updateScenario(
      this.context(actor, 'carrier_purchase.update'),
      id,
      body,
    );
  }

  @Patch('scenarios/:id/status')
  updateScenarioStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id') id: string,
    @Body() body: UpdateRateCollectionScenarioStatusDto,
  ) {
    return this.intelligence.updateScenarioStatus(
      this.context(actor, 'carrier_purchase.update'),
      id,
      body,
    );
  }

  @Post('collect')
  collect(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: RateCollectionRunDto,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.collectionQueue.enqueueManual(
      this.context(actor, 'carrier_purchase.create'),
      body.carrierAccountId,
      key ?? '',
    );
  }

  @Get('snapshots')
  @ApiOperation({
    summary: 'List carrier rate snapshots with source and sample status',
  })
  snapshots(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: RateSnapshotListQueryDto,
  ) {
    return this.intelligence.listSnapshots(
      this.context(actor, 'carrier_purchase.read'),
      query.carrierId,
      query.limit,
    );
  }

  @Post('imports/preview')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'carrierCode'],
      properties: {
        file: { type: 'string', format: 'binary' },
        carrierCode: { type: 'string', maxLength: 30 },
        isSample: { type: 'string', enum: ['true', 'false'], default: 'true' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 100_000, files: 1, fields: 2, fieldSize: 100 },
    }),
  )
  @ApiOperation({
    summary: 'Validate a contract tariff CSV without writing data',
  })
  async previewImport(
    @CurrentUser() actor: AuthPrincipal,
    @UploadedFile() file: UploadedCsv | undefined,
    @Body('carrierCode') carrierCode: unknown,
    @Body('isSample') isSample: unknown,
  ) {
    const context = this.context(actor, 'carrier_purchase.read');
    const input = this.formInput(carrierCode, isSample, this.csv(file));
    return this.intelligence.previewCsv(
      input.csv,
      input.carrierCode,
      input.isSample,
      await this.serviceOptions(context),
    );
  }

  @Post('imports')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'carrierCode'],
      properties: {
        file: { type: 'string', format: 'binary' },
        carrierCode: { type: 'string', maxLength: 30 },
        isSample: { type: 'string', enum: ['true', 'false'], default: 'true' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 100_000, files: 1, fields: 2, fieldSize: 100 },
    }),
  )
  @ApiOperation({
    summary: 'Import validated tariff rows as immutable snapshots',
  })
  async import(
    @CurrentUser() actor: AuthPrincipal,
    @UploadedFile() file: UploadedCsv | undefined,
    @Body('carrierCode') carrierCode: unknown,
    @Body('isSample') isSample: unknown,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    const context = this.context(actor, 'carrier_purchase.create');
    const input = this.formInput(carrierCode, isSample, this.csv(file));
    return this.intelligence.importCsv(
      context,
      input,
      await this.serviceOptions(context),
      idempotencyKey ?? '',
    );
  }
}
