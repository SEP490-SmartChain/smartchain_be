import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ReceiptFinalizationService,
  ReceiptReviewDto,
  ReceiptReviewService,
} from '@orca/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReceiptFinalizationResponseDto,
  ReceiptReviewResponseDto,
  ReceiptReviewStateDto,
} from './receipt-review-response.dto';

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Current assigned warehouse role is required')
@ApiErrorEnvelope(404, 'Receipt is outside this assigned warehouse')
@Controller('v1/warehouses/:warehouseId/asns/:asnId/receiving/reviews')
export class ReceiptReviewController {
  constructor(
    private readonly reviews: ReceiptReviewService,
    private readonly finalization: ReceiptFinalizationService,
  ) {}
  @Get()
  @RequireOrcaAction('asn_review.read')
  @ApiOperation({
    summary:
      'UC-41: Read physical receipt review evidence and immutable decisions',
  })
  @ApiOkEnvelope(ReceiptReviewStateDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
  ) {
    return this.reviews.get(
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
      'UC-41: Assigned Manager approves the complete current QC disposition or returns it for reinspection; stock posting is separate',
  })
  @ApiOkEnvelope(ReceiptReviewResponseDto)
  @ApiErrorEnvelope(400, 'Invalid decision, reason or evidence references')
  @ApiErrorEnvelope(
    409,
    'Incomplete, stale, unreported, ineligible or already reviewed evidence',
  )
  decide(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: ReceiptReviewDto,
  ) {
    return this.reviews.decide(
      asnId,
      input,
      orcaDatabaseContext(actor, 'asn_review.create', { warehouseId }),
    );
  }
  @Post('finalize')
  @HttpCode(200)
  @RequireOrcaAction('asn_review.update')
  @ApiOperation({
    summary:
      'Assigned Staff closes physical receiving after counting and recording video, QC and discrepancies, then the system records the goods into eligible staging bins',
  })
  @ApiOkEnvelope(ReceiptFinalizationResponseDto)
  @ApiErrorEnvelope(400, 'Only a final receiving disposition is accepted')
  @ApiErrorEnvelope(409, 'Incomplete or stale physical receiving evidence')
  finalize(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: ReceiptReviewDto,
  ) {
    return this.finalization.finalize(
      asnId,
      input,
      orcaDatabaseContext(actor, 'asn_review.update', { warehouseId }),
    );
  }
}
