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
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Min } from 'class-validator';

import {
  BankReceiptDto,
  BankReceiptService,
  CommercialVersionCommandDto,
  CreateCustomContractDto,
  CustomContractService,
  CustomInquiryDto,
  OnboardingInvoiceService,
  ReconcileSigningDto,
  SigningReconciliationService,
  ContractViewDto,
} from '@orca/billing';
import { CurrentUser, RequireOrcaAction, type AuthPrincipal } from '@orca/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiCreatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

import {
  ReconciliationQueuedDto,
  InquiryStateDto,
  InquiryListDto,
  InquiryInboxDto,
  CommercialVersionDto,
  InvoicesResponseDto,
  BankEvidenceResponseDto,
  BankReceiptResponseDto,
} from './commercial-response.dto';

interface UploadedPdf {
  readonly buffer: Buffer;
  readonly size: number;
}
class ContractEvidenceUploadDto {
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) expectedVersion!: number;
}
class InquiryInboxQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;
}

@ApiTags('commercial')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Current role and seller scope required')
@Controller('v1/commercial')
export class CommercialAdminController {
  constructor(
    private readonly customs: CustomContractService,
    private readonly bank: BankReceiptService,
    private readonly invoices: OnboardingInvoiceService,
    private readonly reconciliation: SigningReconciliationService,
  ) {}

  @Get('custom-inquiries/pending-sellers')
  @RequireOrcaAction('contract.read')
  @ApiOperation({
    summary: 'ORCA Admin lists sellers awaiting custom contract preparation',
  })
  @ApiOkEnvelope(InquiryInboxDto)
  pendingInquirySellers(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: InquiryInboxQueryDto,
  ) {
    return this.customs.pendingInquirySellers(actor, query.cursor);
  }

  @Post('tenants/:tenantId/signing-requests/:requestId/reconcile')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Admin reconciles a signing request or requeues the initial invoice for a verified contract',
  })
  @ApiCreatedEnvelope(ReconciliationQueuedDto)
  reconcile(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() body: ReconcileSigningDto,
  ) {
    return this.reconciliation.request(
      actor,
      tenantId,
      requestId,
      body.documentId,
    );
  }

  @Post('custom-inquiries')
  @RequireOrcaAction('contract.create')
  @ApiOperation({
    summary: 'Seller Owner submits an idempotent custom-plan inquiry',
  })
  @ApiCreatedEnvelope(InquiryStateDto)
  inquire(@CurrentUser() actor: AuthPrincipal, @Body() body: CustomInquiryDto) {
    return this.customs.inquire(actor, body);
  }

  @Get('custom-inquiries')
  @RequireOrcaAction('contract.read')
  @ApiOperation({
    summary:
      'Seller Owner reads their latest 20 submitted custom-plan inquiries',
  })
  @ApiOkEnvelope(InquiryListDto)
  ownInquiries(@CurrentUser() actor: AuthPrincipal) {
    return this.customs.inquiries(actor);
  }

  @Get('tenants/:tenantId/custom-inquiries')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Admin reads the latest 20 seller custom-plan inquiries, without internal hashes or identity fields',
  })
  @ApiOkEnvelope(InquiryListDto)
  inquiries(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
  ) {
    return this.customs.inquiries(actor, tenantId);
  }

  @Post('tenants/:tenantId/custom-contracts')
  @RequireOrcaAction('contract.create')
  @ApiOperation({
    summary:
      'Admin records negotiated terms after the Seller Owner requests a custom plan',
  })
  @ApiCreatedEnvelope(ContractViewDto)
  @ApiErrorEnvelope(
    409,
    'Seller inquiry required or seller is no longer eligible',
  )
  custom(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: CreateCustomContractDto,
  ) {
    return this.customs.create(actor, tenantId, body);
  }

  @Post('tenants/:tenantId/contracts/:contractId/signed-evidence')
  @RequireOrcaAction('contract.update')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'expectedVersion'],
      properties: {
        file: { type: 'string', format: 'binary' },
        expectedVersion: { type: 'integer', minimum: 1 },
      },
    },
  })
  @ApiCreatedEnvelope(CommercialVersionDto)
  signedEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body() body: ContractEvidenceUploadDto,
    @UploadedFile() file: UploadedPdf | undefined,
  ) {
    return this.customs.uploadSignedEvidence(
      actor,
      tenantId,
      contractId,
      file?.buffer ?? new Uint8Array(),
      body.expectedVersion,
    );
  }

  @Post('tenants/:tenantId/contracts/:contractId/confirm')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Admin confirms the current signed custom contract and queues its onboarding invoice',
  })
  @ApiCreatedEnvelope(ContractViewDto)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Body() body: CommercialVersionCommandDto,
  ) {
    return this.customs.confirm(actor, tenantId, contractId, body);
  }

  @Get('tenants/:tenantId/invoices')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary: 'Admin/Accountant reads an authorized seller invoice projection',
  })
  @ApiOkEnvelope(InvoicesResponseDto)
  listInvoices(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
  ) {
    return this.invoices.list(actor, tenantId);
  }

  @Post('tenants/:tenantId/invoices/:invoiceId/bank-evidence')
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
  bankEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @UploadedFile() file: UploadedPdf | undefined,
  ) {
    return this.bank.uploadEvidence(
      actor,
      tenantId,
      invoiceId,
      file?.buffer ?? new Uint8Array(),
    );
  }

  @Post('tenants/:tenantId/invoices/:invoiceId/bank-receipts')
  @RequireOrcaAction('finance.create')
  @ApiOperation({
    summary:
      'Accountant posts a verified bank receipt, purpose allocations and ledger atomically; ReturnUrl never posts funds',
  })
  @ApiCreatedEnvelope(BankReceiptResponseDto)
  bankReceipt(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('invoiceId', ParseUUIDPipe) invoiceId: string,
    @Body() body: BankReceiptDto,
  ) {
    return this.bank.post(actor, tenantId, invoiceId, body);
  }
}
