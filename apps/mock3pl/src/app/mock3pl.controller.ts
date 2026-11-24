import { MockControlService } from './mock-control.service';
import { mockDirectory } from './mock-scenarios';
import { timingSafeEqual } from 'node:crypto';

import {
  Body,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  Res,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags, ApiResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import {
  MOCK_CARRIERS,
  MockLookupDto,
  MockManualEventDto,
  MockPauseDto,
  MockFastForwardDto,
  MockQuoteDto,
  MockProfileDto,
  MockScenarioDto,
  MockSettlementDto,
  MockShipmentDto,
} from './mock3pl.dto';
import { Mock3plService } from './mock3pl.service';
import { Mock3plStore } from './mock3pl.store';
import { MOCK_CONSOLE } from './mock-console';
import { mockConsoleAsset } from './mock-console.assets';
import { mockLabelPdf } from './mock-label-pdf';

const MOCK_WAYBILL = /^(GHN|GHTK|VIETTEL_POST)-[a-f0-9]{20}$/;

@Controller()
export class MockConsoleController {
  @Get('assets/:filename') asset(
    @Param('filename') filename: string,
    @Res() response: Response,
  ): void {
    const bytes = mockConsoleAsset(filename);
    if (!bytes) throw new NotFoundException('MOCK_ASSET_NOT_FOUND');
    response.setHeader('Cache-Control', 'public, max-age=86400');
    response
      .type(filename.endsWith('.woff2') ? 'font/woff2' : 'text/plain')
      .send(bytes);
  }
  @Get('console') console(@Res() response: Response) {
    response.type('html').send(MOCK_CONSOLE);
  }
}

@Injectable()
export class MockTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const configured = process.env['MOCK_CONTROL_TOKEN'];
    const req = context.switchToHttp().getRequest<Request>();
    const token = req.header('x-mock-token');
    if (
      !configured ||
      !token ||
      Buffer.byteLength(token) !== Buffer.byteLength(configured) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(configured))
    )
      throw new UnauthorizedException();
    return true;
  }
}
function carrierCode(value: string) {
  if (!MOCK_CARRIERS.some((code) => code === value))
    throw new BadRequestException('UNKNOWN_MOCK_CARRIER');
  return value;
}
@ApiTags('Mock 3PL v1 — simulator only')
@ApiHeader({ name: 'x-mock-token', required: true })
@ApiResponse({ status: 400, description: 'Invalid bounded simulator input' })
@ApiResponse({
  status: 401,
  description: 'Missing or invalid development control token',
})
@ApiResponse({
  status: 409,
  description: 'Reference/payload conflict or handover already started',
})
@ApiResponse({
  status: 408,
  description:
    'Uncertain timeout; lookup stable reference before retry/fallback',
})
@ApiResponse({
  status: 503,
  description: 'Injected carrier rejection or unavailable simulator dependency',
})
@UseGuards(MockTokenGuard)
@Controller('v1')
export class Mock3plController {
  constructor(
    private readonly service: Mock3plService,
    private readonly store: Mock3plStore,
    private readonly control: MockControlService,
  ) {}
  @Get('shipments')
  @ApiOperation({
    summary: 'Latest 100 simulator shipments in the selected scenario',
  })
  list(@Query() dto: MockScenarioDto): ReturnType<MockControlService['list']> {
    return this.control.list(dto.scenarioId);
  }
  @Get('carriers/:carrier/directory')
  directory(
    @Param('carrier') carrier: string,
  ): ReturnType<typeof mockDirectory> {
    return mockDirectory(carrierCode(carrier));
  }
  @Post('shipments/:waybill/events')
  @HttpCode(202)
  @ApiOperation({
    summary:
      'Idempotent manual event; queues a signed callback with durable retry',
  })
  event(
    @Param('waybill') waybill: string,
    @Body() dto: MockManualEventDto,
  ): ReturnType<MockControlService['emit']> {
    return this.control.emit(waybill, dto);
  }
  @Post('shipments/:waybill/pause')
  @HttpCode(200)
  pause(
    @Param('waybill') waybill: string,
    @Body() dto: MockPauseDto,
  ): ReturnType<MockControlService['pause']> {
    return this.control.pause(dto.scenarioId, waybill, dto.paused);
  }
  @Post('shipments/:waybill/fast-forward')
  @HttpCode(202)
  fastForward(
    @Param('waybill') waybill: string,
    @Body() dto: MockFastForwardDto,
  ): ReturnType<MockControlService['fastForward']> {
    return this.control.fastForward(
      dto.scenarioId,
      waybill,
      dto.requestRef,
      dto.maxSteps,
    );
  }
  @Post('carriers/:carrier/quote')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Simulator purchase quote by route, volumetric weight and COD; creates no label',
  })
  @ApiResponse({
    status: 200,
    description:
      'Exact chargedFeeVnd/codFeeVnd strings, chargeableWeightG, route and deliveryDays',
  })
  quote(
    @Param('carrier') carrier: string,
    @Body() dto: MockQuoteDto,
  ): ReturnType<Mock3plService['quote']> {
    return this.service.quote(carrierCode(carrier), dto);
  }
  @Post('carriers/:carrier/shipments')
  @ApiResponse({
    status: 201,
    schema: {
      type: 'object',
      properties: {
        carrierCode: { type: 'string' },
        packageRef: { type: 'string' },
        waybill: { type: 'string' },
        status: { type: 'string' },
        createdAt: { type: 'string', format: 'date-time' },
        labelPath: { type: 'string' },
        codVnd: { type: 'string', pattern: '^[0-9]+$' },
        chargedFeeVnd: { type: 'string', pattern: '^[0-9]+$' },
      },
    },
  })
  @ApiOperation({
    summary: 'Idempotent simulated booking; uncertain timeout requires lookup',
  })
  create(@Param('carrier') carrier: string, @Body() dto: MockShipmentDto) {
    return this.service.create(carrierCode(carrier), dto);
  }
  @Get('carriers/:carrier/shipments')
  @ApiResponse({
    status: 200,
    description:
      'Found=false confirms no committed label in this mock; lookup never creates a label',
    schema: {
      type: 'object',
      properties: {
        found: { type: 'boolean' },
        shipment: { type: 'object', nullable: true },
      },
    },
  })
  @ApiOperation({
    summary: 'Look up the stable scenario/account/package reference',
  })
  lookup(@Param('carrier') carrier: string, @Query() dto: MockLookupDto) {
    return this.service.lookup(carrierCode(carrier), dto);
  }
  @Post('carriers/:carrier/cancel')
  @HttpCode(200)
  cancel(@Param('carrier') carrier: string, @Body() dto: MockLookupDto) {
    return this.service.cancel(carrierCode(carrier), dto);
  }
  @Get('carriers/:carrier/profile')
  profile(@Param('carrier') carrier: string, @Query() dto: MockScenarioDto) {
    return this.service.profile(dto.scenarioId, carrierCode(carrier));
  }
  @Put('carriers/:carrier/profile')
  setProfile(
    @Param('carrier') carrier: string,
    @Query() dto: MockScenarioDto,
    @Body() profile: MockProfileDto,
  ) {
    return this.service.setProfile(
      dto.scenarioId,
      carrierCode(carrier),
      profile,
    );
  }
  @Get('counters') counters(@Query() dto: MockScenarioDto) {
    return this.store.counters(dto.scenarioId);
  }
  @Post('reset')
  @HttpCode(200)
  async reset(@Body() dto: MockScenarioDto) {
    await this.store.reset(dto.scenarioId);
    return { reset: true };
  }
  @Get('carriers/:carrier/settlement')
  @ApiResponse({
    status: 200,
    description:
      'CSV v1: batch/waybill/status/COD/shipping fee/return fee/exact net VND',
    content: { 'text/csv': { schema: { type: 'string' } } },
  })
  async settlement(
    @Param('carrier') carrier: string,
    @Query() dto: MockSettlementDto,
    @Res() res: Response,
  ) {
    res
      .type('text/csv')
      .send(
        await this.service.settlement(
          dto.scenarioId,
          carrierCode(carrier),
          dto.batchId,
        ),
      );
  }
  @Get('tracking/:waybill')
  @ApiOperation({ summary: 'Current committed simulator tracking observation' })
  async tracking(
    @Param('waybill') waybill: string,
    @Query() dto: MockScenarioDto,
  ) {
    await this.registeredLabel(dto.scenarioId, waybill);
    const raw = await this.store.label(dto.scenarioId, waybill);
    const source = JSON.parse(raw ?? '{}') as {
      carrierCode: string;
      accountRef: string;
      packageRef: string;
    };
    const row = await this.store.lookup(
      dto.scenarioId,
      this.store.shipmentKey(
        source.carrierCode,
        source.accountRef,
        source.packageRef,
      ),
    );
    if (!row) throw new NotFoundException();
    return {
      trackingNumber: row.waybill,
      status: row.status === 'CREATED' ? 'LABEL_CREATED' : row.status,
      eventTime: row.updatedAt ?? row.createdAt,
    };
  }
  @Get('labels/:waybill/pdf')
  @ApiOperation({
    summary:
      'Registered simulator label as PDF (same media type as carrier labels)',
  })
  @ApiResponse({
    status: 200,
    content: {
      'application/pdf': { schema: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Label does not exist in the selected scenario',
  })
  async labelPdf(
    @Param('waybill') waybill: string,
    @Query() dto: MockScenarioDto,
    @Res() res: Response,
  ) {
    await this.registeredLabel(dto.scenarioId, waybill);
    res.type('application/pdf').send(mockLabelPdf(waybill));
  }
  /** Both label formats serve only a waybill this scenario actually committed. */
  private async registeredLabel(scenarioId: string, waybill: string) {
    if (!MOCK_WAYBILL.test(waybill)) throw new BadRequestException();
    if (!(await this.store.label(scenarioId, waybill)))
      throw new NotFoundException('MOCK_LABEL_NOT_FOUND');
  }
  @Get('labels/:waybill')
  @ApiResponse({
    status: 200,
    content: { 'image/svg+xml': { schema: { type: 'string' } } },
  })
  @ApiResponse({
    status: 404,
    description: 'Label does not exist in the selected scenario',
  })
  async label(
    @Param('waybill') waybill: string,
    @Query() dto: MockScenarioDto,
    @Res() res: Response,
  ) {
    await this.registeredLabel(dto.scenarioId, waybill);
    res
      .type('image/svg+xml')
      .send(
        `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="240"><rect width="600" height="240" fill="white"/><text x="24" y="50" font-size="24">ORCA TEST LABEL</text><text x="24" y="100" font-size="18">${waybill}</text><text x="24" y="150">Simulator — not valid for carrier handover</text></svg>`,
      );
  }
}
