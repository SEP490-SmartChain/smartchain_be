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
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  ReceiptEvidenceDto,
  ReceiptEvidenceService,
} from '@smartchain/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReceiptEvidenceDownloadDto,
  ReceiptEvidenceListDto,
  ReceiptEvidenceResponseDto,
  ReceiptEvidenceUploadDto,
} from './receipt-evidence-response.dto';

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Live warehouse assignment is required')
@ApiErrorEnvelope(
  404,
  'Counted record or image is not visible in this warehouse and ASN',
)
@Controller(
  'v1/warehouses/:warehouseId/asns/:asnId/receiving/records/:recordId/evidence',
)
export class ReceiptEvidenceController {
  constructor(private readonly evidence: ReceiptEvidenceService) {}

  @Get()
  @RequireOrcaAction('asn_evidence.read')
  @ApiOperation({
    summary:
      'UC-39: List confirmed photos and the current Staff uploader’s pending intents',
  })
  @ApiOkEnvelope(ReceiptEvidenceListDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) recordId: string,
  ) {
    return this.evidence.list(
      asnId,
      recordId,
      orcaDatabaseContext(actor, 'asn_evidence.read', { warehouseId }),
    );
  }

  @Post('presign')
  @HttpCode(200)
  @RequireOrcaAction('asn_evidence.create')
  @ApiOperation({
    summary:
      'UC-39: Assigned Staff starts a private, checksum-bound photo upload for counted goods',
  })
  @ApiOkEnvelope(ReceiptEvidenceUploadDto)
  @ApiErrorEnvelope(400, 'Invalid image metadata')
  @ApiErrorEnvelope(
    409,
    'Closed record, photo limit, or operation key reused for different bytes',
  )
  @ApiErrorEnvelope(429, 'Upload request rate limit')
  @ApiErrorEnvelope(503, 'Storage or rate limiter unavailable')
  presign(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) recordId: string,
    @Body() input: ReceiptEvidenceDto,
  ) {
    return this.evidence.presign(
      asnId,
      recordId,
      input,
      orcaDatabaseContext(actor, 'asn_evidence.create', { warehouseId }),
    );
  }

  @Post(':evidenceId/confirm')
  @HttpCode(200)
  @RequireOrcaAction('asn_evidence.update')
  @ApiOperation({
    summary:
      'UC-39: Original uploader confirms stored size, MIME, SHA-256 and image signature; same confirmation replays',
  })
  @ApiOkEnvelope(ReceiptEvidenceResponseDto)
  @ApiErrorEnvelope(400, 'Missing object, changed bytes or mislabeled image')
  @ApiErrorEnvelope(409, 'Closed or changed receiving record')
  @ApiErrorEnvelope(503, 'Storage unavailable; confirmation can be retried')
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) recordId: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
  ) {
    return this.evidence.confirm(
      asnId,
      recordId,
      evidenceId,
      orcaDatabaseContext(actor, 'asn_evidence.update', { warehouseId }),
    );
  }

  @Get(':evidenceId/download')
  @RequireOrcaAction('asn_evidence.read')
  @ApiOperation({
    summary:
      'UC-39: Assigned Staff or Manager reads a confirmed private image via a five-minute URL',
  })
  @ApiOkEnvelope(ReceiptEvidenceDownloadDto)
  @ApiErrorEnvelope(409, 'Image has not been confirmed')
  download(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) recordId: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
  ) {
    return this.evidence.download(
      asnId,
      recordId,
      evidenceId,
      orcaDatabaseContext(actor, 'asn_evidence.read', { warehouseId }),
    );
  }
}
