import type { Response } from 'express';
import { Res } from '@nestjs/common';
import { ApiProduces, ApiResponse } from '@nestjs/swagger';
import { RawResponse } from '../common/http/raw-response.decorator';
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import {
  CloseoutSettlementService,
  CloseoutSummaryDto,
  CloseoutOffsetCommandDto,
  CloseoutRefundCommandDto,
  CloseoutMutationDto,
  InvoiceTargetQueryDto,
  LedgerEntryViewDto,
  LedgerQueryDto,
  LedgerQueryService,
  LedgerSummaryDto,
  OnDemandPayoutCommandDto,
  OnDemandPayoutService,
  PayoutCommandDto,
  PayoutCommandService,
  PayoutDisputeCommandDto,
  PayoutLineViewDto,
  PayoutMutationDto,
  PayoutQueryDto,
  PayoutQueryService,
  PayoutResolveCommandDto,
  PayoutStatementViewDto,
  PayoutStatementDetailDto,
  PayoutTransferCommandDto,
} from '@orca/billing';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { BankEvidenceResponseDto } from './commercial-response.dto';

@Controller('v1/billing')
@ApiTags('seller-ledger-payouts')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Live financial role and seller resource required')
export class LedgerPayoutController {
  constructor(
    private readonly ledger: LedgerQueryService,
    private readonly payouts: PayoutQueryService,
    private readonly commands: PayoutCommandService,
    private readonly closeout: CloseoutSettlementService,
    private readonly onDemand: OnDemandPayoutService,
  ) {}

  @Get('closeout')
  @RequireOrcaAction('finance.read')
  @ApiOkEnvelope(CloseoutSummaryDto)
  closeoutSummary(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InvoiceTargetQueryDto,
  ) {
    return this.closeout.summary(actor, query.tenantId);
  }

  @Post('closeout/evidence')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiCreatedEnvelope(BankEvidenceResponseDto)
  closeoutEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InvoiceTargetQueryDto,
    @UploadedFile() file: { buffer: Uint8Array } | undefined,
  ) {
    return this.closeout.uploadEvidence(
      actor,
      query.tenantId,
      file?.buffer ?? new Uint8Array(),
    );
  }

  @Post('closeout/offsets')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(CloseoutMutationDto)
  offset(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: CloseoutOffsetCommandDto,
  ) {
    return this.closeout.offset(actor, query.tenantId, command);
  }

  @Post('closeout/refunds')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(CloseoutMutationDto)
  refund(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: CloseoutRefundCommandDto,
  ) {
    return this.closeout.refund(actor, query.tenantId, command);
  }

  @Get('ledger/summary')
  @RequireOrcaAction('finance.read')
  @ApiOkEnvelope(LedgerSummaryDto)
  @ApiOperation({
    summary:
      'Own or authorized seller operating/deposit balance, FIFO debt age and credit-limit state',
  })
  summary(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InvoiceTargetQueryDto,
  ) {
    return this.ledger.summary(actor, query.tenantId);
  }

  @Get('ledger')
  @RequireOrcaAction('finance.read')
  @ApiPaginatedEnvelope(LedgerEntryViewDto)
  @ApiOperation({
    summary:
      'Immutable seller money entries; page totals are not ledger balances',
  })
  entries(@CurrentUser() actor: AuthPrincipal, @Query() query: LedgerQueryDto) {
    return this.ledger.entries(actor, query);
  }

  @Get('statements')
  @RequireOrcaAction('finance.read')
  @ApiPaginatedEnvelope(PayoutStatementViewDto)
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: PayoutQueryDto) {
    return this.payouts.list(actor, query);
  }

  @Get('statements/awaiting-approval')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.read')
  @ApiPaginatedEnvelope(PayoutStatementViewDto)
  @ApiOperation({
    summary:
      'ORCA Accountant queue of frozen seller statements waiting for approval (all sellers)',
  })
  awaitingApproval(@CurrentUser() actor: AuthPrincipal) {
    return this.payouts.awaitingApproval(actor);
  }

  @Get('sellers')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary: 'ORCA Accountant seller picker: active sellers (id, name, slug)',
  })
  sellerDirectory(@CurrentUser() actor: AuthPrincipal) {
    return this.payouts.sellerDirectory(actor);
  }

  @Get('statements/:id')
  @RequireOrcaAction('finance.read')
  @ApiOkEnvelope(PayoutStatementDetailDto)
  @ApiOperation({
    summary:
      'Frozen statement with full-statement open-dispute totals and recorded manual transfer; no private evidence URL.',
  })
  detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
  ) {
    return this.payouts.detail(actor, id, query.tenantId);
  }

  @Get('statements/:id/pdf')
  @RequireOrcaAction('finance.read')
  @RawResponse()
  @ApiOperation({
    summary:
      'Export a scoped statement copy; approval is not payment and no private evidence key is exposed',
  })
  @ApiProduces('application/pdf')
  @ApiResponse({ status: 200, schema: { type: 'string', format: 'binary' } })
  async pdf(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const bytes = await this.payouts.pdf(actor, id, query.tenantId);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="statement-${id}.pdf"`,
    );
    response.send(bytes);
  }

  @Get('statements/:id/lines')
  @RequireOrcaAction('finance.read')
  @ApiPaginatedEnvelope(PayoutLineViewDto)
  @ApiOperation({
    summary:
      'Source-traceable statement lines and disputes; no carrier purchase margin or private evidence keys',
  })
  lines(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PayoutQueryDto,
  ) {
    return this.payouts.lines(actor, id, query);
  }

  @Post('statements/on-demand')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiOperation({
    summary:
      'Freeze and send a statement for an Accountant-chosen period without waiting for the weekly cutoff; review, approval and transfer then use the statement commands',
  })
  @ApiCreatedEnvelope(PayoutMutationDto)
  @ApiErrorEnvelope(400, 'Period ends in the future or spans more than 92 days')
  @ApiErrorEnvelope(
    422,
    'No unsettled ledger entries were posted in the chosen period',
  )
  createOnDemand(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: OnDemandPayoutCommandDto,
  ) {
    return this.onDemand.create(actor, query.tenantId, command);
  }

  @Post('statements/:id/send')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(PayoutMutationDto)
  send(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutCommandDto,
  ) {
    return this.commands.send(actor, id, query.tenantId, command);
  }

  @Post('statements/:id/confirm')
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('statement_review.update')
  @ApiCreatedEnvelope(PayoutMutationDto)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutCommandDto,
  ) {
    return this.commands.confirm(actor, id, query.tenantId, command);
  }

  @Post('statements/:id/lines/:lineId/disputes')
  @RequireRoles('SELLER_OWNER')
  @RequireOrcaAction('payout_review.create')
  @ApiCreatedEnvelope(PayoutMutationDto)
  dispute(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineId', ParseUUIDPipe) lineId: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutDisputeCommandDto,
  ) {
    return this.commands.dispute(actor, id, lineId, query.tenantId, command);
  }

  @Post('statements/:id/disputes/:disputeId/resolve')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(PayoutMutationDto)
  resolve(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('disputeId', ParseUUIDPipe) disputeId: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutResolveCommandDto,
  ) {
    return this.commands.resolve(actor, id, disputeId, query.tenantId, command);
  }

  @Post('statements/:id/approve')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(PayoutMutationDto)
  approve(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutCommandDto,
  ) {
    return this.commands.approve(actor, id, query.tenantId, command);
  }

  @Post('statements/:id/transfer-evidence')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiCreatedEnvelope(BankEvidenceResponseDto)
  evidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @UploadedFile() file: { buffer: Uint8Array } | undefined,
  ) {
    return this.commands.uploadEvidence(
      actor,
      id,
      query.tenantId,
      file?.buffer ?? new Uint8Array(),
    );
  }

  @Post('statements/:id/transfers')
  @RequireRoles('ORCA_ACCOUNTANT')
  @RequireOrcaAction('finance.create')
  @ApiCreatedEnvelope(PayoutMutationDto)
  @ApiOperation({
    summary:
      'Record actual evidenced manual transfer, one payout debit and PAID atomically; approval alone never posts money',
  })
  pay(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Body() command: PayoutTransferCommandDto,
  ) {
    return this.commands.pay(actor, id, query.tenantId, command);
  }
}
