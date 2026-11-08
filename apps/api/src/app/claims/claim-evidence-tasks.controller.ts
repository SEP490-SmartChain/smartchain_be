import {
  Body,
  Controller,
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
  ClaimEvidenceDto,
  ClaimEvidenceTaskService,
  ClaimVersionDto,
} from '@orca/reconciliation';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ClaimEvidenceTaskConfirmResponseDto,
  ClaimEvidenceTaskQueryDto,
  ClaimEvidenceTasksPageResponseDto,
  ClaimUploadResponseDto,
} from './claim-response.dto';

@Controller('v1/claims/evidence-tasks')
@WarehouseQueryScope()
@ApiTags('claims')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(
  403,
  'Warehouse Manager with a live warehouse assignment required',
)
@ApiErrorEnvelope(404, 'Claim or evidence is not visible')
@ApiErrorEnvelope(409, 'Stale claim version or changed evidence metadata')
@ApiErrorEnvelope(422, 'Claim is not open or evidence upload is not valid')
@ApiErrorEnvelope(
  429,
  'Upload rate limit exceeded; retry after the Retry-After seconds',
)
export class ClaimEvidenceTasksController {
  constructor(private readonly tasks: ClaimEvidenceTaskService) {}

  @Get()
  @RequireOrcaAction('claim_evidence_task.read')
  @ApiOperation({
    summary:
      'Assigned Warehouse Manager queue with a minimal claim evidence-task projection',
  })
  @ApiOkEnvelope(ClaimEvidenceTasksPageResponseDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: ClaimEvidenceTaskQueryDto,
  ) {
    return this.tasks.list(
      orcaDatabaseContext(actor, 'claim_evidence_task.read', {
        warehouseId: query.warehouseId,
      }),
      query.warehouseId,
      query.after,
    );
  }

  @Post(':claimId/evidence/presign')
  @HttpCode(200)
  @RequireOrcaAction('claim_evidence_task.create')
  @ApiOperation({
    summary:
      'Create or reuse an immutable checksum-bound evidence upload intent',
  })
  @ApiOkEnvelope(ClaimUploadResponseDto)
  presign(
    @CurrentUser() actor: AuthPrincipal,
    @Param('claimId', new ParseUUIDPipe({ version: '4' })) claimId: string,
    @Body() body: ClaimEvidenceDto,
    @Query() query: ClaimEvidenceTaskQueryDto,
  ) {
    return this.tasks.presign(
      claimId,
      query.warehouseId,
      body,
      orcaDatabaseContext(actor, 'claim_evidence_task.create', {
        warehouseId: query.warehouseId,
      }),
    );
  }

  @Post(':claimId/evidence/:evidenceId/confirm')
  @HttpCode(200)
  @RequireOrcaAction('claim_evidence_task.update')
  @ApiOperation({
    summary:
      'Verify stored bytes and confirm evidence after rechecking live warehouse scope',
  })
  @ApiOkEnvelope(ClaimEvidenceTaskConfirmResponseDto)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('claimId', new ParseUUIDPipe({ version: '4' })) claimId: string,
    @Param('evidenceId', new ParseUUIDPipe({ version: '4' }))
    evidenceId: string,
    @Body() body: ClaimVersionDto,
    @Query() query: ClaimEvidenceTaskQueryDto,
  ) {
    return this.tasks.confirm(
      claimId,
      query.warehouseId,
      evidenceId,
      body,
      orcaDatabaseContext(actor, 'claim_evidence_task.update', {
        warehouseId: query.warehouseId,
      }),
    );
  }
}
