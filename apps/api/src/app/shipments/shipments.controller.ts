import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import { DispatchRepository, ShipmentQueryDto } from '@smartchain/dispatch';
import { ApplicationError, ShipmentLabelStorage } from '@smartchain/shared';
import { RawResponse } from '../common/http/raw-response.decorator';

// Sellers (TENANT) and ORCA staff (PLATFORM) share these reads: gate on the central
// shipment.read grant, since a mixed-scope @RequireRoles denies everyone.
@Controller('v1/shipments')
@ApiTags('Shipments')
@ApiBearerAuth()
@RequireOrcaAction('shipment.read')
export class ShipmentsController {
  constructor(
    private readonly repository: DispatchRepository,
    private readonly labels: ShipmentLabelStorage,
  ) {}
  @Get()
  @ApiOperation({
    summary:
      'List scoped shipment metadata without prices, credentials or recipient PII',
  })
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: ShipmentQueryDto) {
    return this.repository.list(
      orcaDatabaseContext(actor, 'shipment.read'),
      query,
    );
  }
  @Get(':id')
  @ApiOperation({
    summary:
      'Read a shipment in the current seller or assigned warehouse scope',
  })
  async detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return (
      await this.repository.detail(
        orcaDatabaseContext(actor, 'shipment.read'),
        id,
      )
    ).view;
  }
  @Get(':id/label')
  @RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER')
  @RawResponse()
  @ApiProduces('application/pdf')
  @ApiResponse({
    status: 200,
    description: 'Authorized private PDF artifact',
    schema: { type: 'string', format: 'binary' },
  })
  async label(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ) {
    const shipment = await this.repository.detail(
      orcaDatabaseContext(actor, 'shipment.read'),
      id,
    );
    if (!shipment.labelKey)
      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'DISPATCH.LABEL_PENDING',
        message: 'The carrier label is not ready yet.',
      });
    if (
      shipment.labelKey !==
      `shipment-labels/${shipment.view.tenantId}/${shipment.view.id}.pdf`
    )
      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'DISPATCH.INVALID_LABEL_KEY',
        message: 'The shipment label requires verification.',
      });
    const bytes = await this.labels.get(shipment.labelKey);
    response.setHeader('Cache-Control', 'private, no-store');
    response
      .type('application/pdf')
      .attachment(`shipment-${id}.pdf`)
      .send(Buffer.from(bytes));
  }
}
