import {
  Body,
  Controller,
  Delete,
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
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { ReceiptMediaDto, ReceiptEvidenceService } from '@orca/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReceiptEvidenceDownloadDto,
  ReceiptEvidenceDeleteDto,
  ReceiptEvidenceListDto,
  ReceiptEvidenceResponseDto,
  ReceiptEvidenceUploadDto,
} from './receipt-evidence-response.dto';

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Live warehouse assignment is required')
@ApiErrorEnvelope(
  404,
  'Receipt or media is not visible in this warehouse and ASN',
)
@Controller('v1/warehouses/:warehouseId/asns/:asnId/receiving/evidence')
export class ReceiptSessionEvidenceController {
  constructor(private readonly evidence: ReceiptEvidenceService) {}

  @Get()
  @RequireOrcaAction('asn_evidence.read')
  @ApiOperation({
    summary:
      'UC-39: List confirmed medias and the current Staff uploader’s pending intents',
  })
  @ApiOkEnvelope(ReceiptEvidenceListDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
  ) {
    return this.evidence.list(
      asnId,
      null,
      orcaDatabaseContext(actor, 'asn_evidence.read', { warehouseId }),
    );
  }

  @Post('presign')
  @HttpCode(200)
  @RequireOrcaAction('asn_evidence.create')
  @ApiOperation({
    summary:
      'UC-39: Assigned Staff starts a private, checksum-bound media upload for the receiving session',
  })
  @ApiOkEnvelope(ReceiptEvidenceUploadDto)
  @ApiErrorEnvelope(400, 'Invalid media metadata')
  @ApiErrorEnvelope(
    409,
    'Closed record, media limit, or operation key reused for different bytes',
  )
  @ApiErrorEnvelope(429, 'Upload request rate limit')
  @ApiErrorEnvelope(503, 'Storage or rate limiter unavailable')
  presign(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: ReceiptMediaDto,
  ) {
    return this.evidence.presign(
      asnId,
      null,
      input,
      orcaDatabaseContext(actor, 'asn_evidence.create', { warehouseId }),
    );
  }

  @Post(':evidenceId/confirm')
  @HttpCode(200)
  @RequireOrcaAction('asn_evidence.update')
  @ApiOperation({
    summary:
      'UC-39: Original uploader confirms stored size, MIME, SHA-256 and media signature; same confirmation replays',
  })
  @ApiOkEnvelope(ReceiptEvidenceResponseDto)
  @ApiErrorEnvelope(400, 'Missing object, changed bytes or mislabeled media')
  @ApiErrorEnvelope(409, 'Closed or changed receiving record')
  @ApiErrorEnvelope(503, 'Storage unavailable; confirmation can be retried')
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
  ) {
    return this.evidence.confirm(
      asnId,
      null,
      evidenceId,
      orcaDatabaseContext(actor, 'asn_evidence.update', { warehouseId }),
    );
  }

  @Get(':evidenceId/download')
  @RequireOrcaAction('asn_evidence.read')
  @ApiOperation({
    summary:
      'UC-39: Assigned Staff or Manager reads a confirmed private media via a five-minute URL',
  })
  @ApiOkEnvelope(ReceiptEvidenceDownloadDto)
  @ApiErrorEnvelope(409, 'Image has not been confirmed')
  download(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
  ) {
    return this.evidence.download(
      asnId,
      null,
      evidenceId,
      orcaDatabaseContext(actor, 'asn_evidence.read', { warehouseId }),
    );
  }

  @Delete(':evidenceId')
  @HttpCode(200)
  @RequireOrcaAction('asn_evidence.update')
  @ApiOperation({
    summary:
      'UC-39: Original uploader removes receipt-session media with an auditable tombstone and idempotent storage cleanup',
  })
  @ApiOkEnvelope(ReceiptEvidenceDeleteDto)
  @ApiErrorEnvelope(409, 'Closed receipt or media state conflict')
  @ApiErrorEnvelope(503, 'Private storage cleanup can be retried')
  delete(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
  ) {
    return this.evidence.delete(
      asnId,
      null,
      evidenceId,
      orcaDatabaseContext(actor, 'asn_evidence.update', { warehouseId }),
    );
  }
}
