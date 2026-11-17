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
  ApiTags,
} from '@nestjs/swagger';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { ReceiptCartonDto, ReceiptCartonService } from '@orca/inventory';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

export class ReceiptCartonResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) reviewId!: string;
  @ApiProperty({ minimum: 0, maximum: 1000000 }) actualCartonCount!: number;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'date-time' }) confirmedAt!: Date;
}
export class ReceiptCartonStateDto {
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty() canConfirm!: boolean;
  @ApiProperty({ type: ReceiptCartonResponseDto, nullable: true })
  confirmation!: ReceiptCartonResponseDto | null;
}

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Current assigned warehouse review role is required')
@ApiErrorEnvelope(404, 'Receipt is outside this warehouse')
@Controller('v1/warehouses/:warehouseId/asns/:asnId/receiving/cartons')
export class ReceiptCartonController {
  constructor(private readonly cartons: ReceiptCartonService) {}
  @Get()
  @RequireOrcaAction('asn_review.read')
  @ApiOperation({
    summary:
      'SS-1073: Read actual carton confirmation; excludes financial information',
  })
  @ApiOkEnvelope(ReceiptCartonStateDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
  ) {
    return this.cartons.get(
      asnId,
      orcaDatabaseContext(actor, 'asn_review.read', { warehouseId }),
    );
  }
  @Post()
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('asn_review.create')
  @ApiOperation({
    summary:
      'SS-1073: Assigned Manager confirms physical cartons after receipt approval; internal worker prices separately',
  })
  @ApiOkEnvelope(ReceiptCartonResponseDto)
  @ApiErrorEnvelope(400, 'Invalid physical carton count or reason')
  @ApiErrorEnvelope(409, 'Receipt is stale, unapproved or already confirmed')
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: ReceiptCartonDto,
  ) {
    return this.cartons.confirm(
      asnId,
      input,
      orcaDatabaseContext(actor, 'asn_review.create', { warehouseId }),
    );
  }
}
