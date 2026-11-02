import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  CurrentUser,
  RequireOrcaAction,
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ClaimsService,
  ClaimCreateDto,
  ClaimDecisionDto,
  ClaimEvidenceDto,
  ClaimInvestigationDto,
  ClaimVersionDto,
} from '@orca/reconciliation';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ClaimQueryDto,
  ClaimCancelResponseDto,
  ClaimCommandResponseDto,
  ClaimConfirmResponseDto,
  ClaimDetailResponseDto,
  ClaimDownloadResponseDto,
  ClaimPageResponseDto,
  ClaimSourcesPageResponseDto,
  ClaimUploadResponseDto,
} from './claim-response.dto';

@Controller('v1/claims')
@WarehouseQueryScope()
@ApiTags('claims')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Live claim role and warehouse scope required')
@ApiErrorEnvelope(404, 'Claim or evidence is not visible')
@ApiErrorEnvelope(409, 'Stale claim or changed operation key')
@ApiErrorEnvelope(422, 'Claim is not ready for this transition')
export class ClaimsController {
  constructor(private readonly claims: ClaimsService) {}
  @Get()
  @RequireOrcaAction('claim.read')
  @ApiOperation({ summary: 'UC-115/116: scoped claim queue' })
  @ApiOkEnvelope(ClaimPageResponseDto)
  list(@CurrentUser() actor: AuthPrincipal, @Query() q: ClaimQueryDto) {
    return this.claims.list(
      orcaDatabaseContext(actor, 'claim.read', { warehouseId: q.warehouseId }),
      q.after,
      q.status,
    );
  }
  @Get('options')
  @RequireOrcaAction('claim_options.read')
  @ApiOperation({
    summary: 'Owner or assigned Ops parcel items eligible for a claim',
  })
  @ApiOkEnvelope(ClaimSourcesPageResponseDto)
  options(@CurrentUser() actor: AuthPrincipal, @Query() q: ClaimQueryDto) {
    return this.claims.options(
      orcaDatabaseContext(actor, 'claim_options.read', {
        warehouseId: q.warehouseId,
      }),
      q.search,
      q.after,
    );
  }
  @Get(':id')
  @RequireOrcaAction('claim.read')
  @ApiOperation({
    summary: 'Private claim evidence, investigation and decision trail',
  })
  @ApiOkEnvelope(ClaimDetailResponseDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.get(
      id,
      orcaDatabaseContext(actor, 'claim.read', { warehouseId: q.warehouseId }),
    );
  }
  @Post()
  @HttpCode(200)
  @RequireOrcaAction('claim.create')
  @ApiOperation({
    summary:
      'Open one item/parcel claim with server-bound quantity and contract cap',
  })
  @ApiOkEnvelope(ClaimCommandResponseDto)
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: ClaimCreateDto,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.create(
      body,
      orcaDatabaseContext(actor, 'claim.create', {
        warehouseId: q.warehouseId,
      }),
    );
  }
  @Post(':id/investigation')
  @HttpCode(200)
  @RequireOrcaAction('claim_investigation.update')
  @ApiOperation({
    summary:
      'Assigned Ops classifies liability and records evidence completion',
  })
  @ApiOkEnvelope(ClaimCommandResponseDto)
  investigate(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ClaimInvestigationDto,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.investigate(
      id,
      body,
      orcaDatabaseContext(actor, 'claim_investigation.update', {
        warehouseId: q.warehouseId,
      }),
    );
  }
  @Post(':id/decision')
  @HttpCode(200)
  @RequireOrcaAction('claim_decision.update')
  @ApiOperation({
    summary:
      'Accountant approves capped credit or rejects; carrier recovery is independent',
  })
  @ApiOkEnvelope(ClaimCommandResponseDto)
  decide(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ClaimDecisionDto,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.decide(
      id,
      body,
      orcaDatabaseContext(actor, 'claim_decision.update', {
        warehouseId: q.warehouseId,
      }),
    );
  }
  @Post(':id/evidence/presign')
  @HttpCode(200)
  @RequireOrcaAction('claim_evidence.create')
  @ApiOperation({
    summary:
      'Original Owner/Ops uploader starts a private checksum-bound photo upload',
  })
  @ApiOkEnvelope(ClaimUploadResponseDto)
  presign(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ClaimEvidenceDto,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.presign(
      id,
      body,
      orcaDatabaseContext(actor, 'claim_evidence.create', {
        warehouseId: q.warehouseId,
      }),
    );
  }
  @Post(':id/evidence/:evidenceId/confirm')
  @HttpCode(200)
  @RequireOrcaAction('claim_evidence.update')
  @ApiOperation({
    summary:
      'Verify stored image bytes before committing evidence; recheck live scope after I/O',
  })
  @ApiOkEnvelope(ClaimConfirmResponseDto)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
    @Body() body: ClaimVersionDto,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.confirm(
      id,
      evidenceId,
      body,
      orcaDatabaseContext(actor, 'claim_evidence.update', {
        warehouseId: q.warehouseId,
      }),
    );
  }
  @Get(':id/evidence/:evidenceId/download')
  @RequireOrcaAction('claim_evidence.read')
  @ApiOperation({
    summary: 'Short-lived download for currently authorized claim viewers',
  })
  @ApiOkEnvelope(ClaimDownloadResponseDto)
  download(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.download(
      id,
      evidenceId,
      orcaDatabaseContext(actor, 'claim_evidence.read', {
        warehouseId: q.warehouseId,
      }),
    );
  }
  @Delete(':id/evidence/:evidenceId')
  @RequireOrcaAction('claim_evidence.delete')
  @ApiOperation({
    summary:
      'Original uploader cancels an unverified photo intent; confirmed evidence is immutable',
  })
  @ApiOkEnvelope(ClaimCancelResponseDto)
  cancel(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
    @Query() q: ClaimQueryDto,
  ) {
    return this.claims.cancel(
      id,
      evidenceId,
      orcaDatabaseContext(actor, 'claim_evidence.delete', {
        warehouseId: q.warehouseId,
      }),
    );
  }
}
