import {
  Body,
  Controller,
  Get,
  HttpCode,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';

import {
  CreatePlanVersionDto,
  PublishAgreementDto,
  StartSigningDto,
  MockOnboardingPaymentService,
  MockOnboardingPaymentDto,
  PlanCatalogService,
  SellerContractService,
  OnboardingInvoiceService,
  CommercialLifecycleService,
  RequestPlanChangeDto,
  RejectPlanChangeDto,
  CommercialVersionCommandDto,
  CommercialUsageService,
  ServiceStatusCommandDto,
} from '@orca/billing';
import { CurrentUser, RequireOrcaAction, type AuthPrincipal } from '@orca/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiCreatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

import {
  PlanCatalogDto,
  PublishedTermsDto,
  AgreementRatesDto,
  ContractsResponseDto,
  InvoicesResponseDto,
  SellerResourcesDto,
  QuotasResponseDto,
  ServiceStateDto,
  MockPaymentResponseDto,
  ClosureStateDto,
  PlanChangeStateDto,
  CommercialIdDto,
} from './commercial-response.dto';

class SigningResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() contractId!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) errorCode!: string | null;
  @ApiProperty({ nullable: true }) completedAt!: string | null;
  @ApiProperty() hasEvidence!: boolean;
}
class SigningSessionDto {
  @ApiProperty({
    description: 'Short-lived signNow bearer URL. Do not persist or log.',
  })
  signingUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
class ArtifactDownloadDto {
  @ApiProperty() downloadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
class PublishedAgreementDto {
  @ApiProperty() id!: string;
  @ApiProperty() versionRef!: string;
}

@ApiTags('commercial')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Current role and seller scope required')
@ApiErrorEnvelope(409, 'Stale terms or signing outcome requires review')
@Controller('v1/commercial')
export class CommercialController {
  constructor(
    private readonly mockPayments: MockOnboardingPaymentService,
    private readonly plans: PlanCatalogService,
    private readonly contracts: SellerContractService,
    private readonly invoices: OnboardingInvoiceService,
    private readonly lifecycle: CommercialLifecycleService,
    private readonly usage: CommercialUsageService,
  ) {}

  @Post('tenants/:tenantId/service-status')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Admin changes service state using current serviceVersion, reason and verified funding for reactivation',
  })
  @ApiCreatedEnvelope(ServiceStateDto)
  serviceStatus(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: ServiceStatusCommandDto,
  ) {
    return this.lifecycle.setService(actor, tenantId, body);
  }

  @Post('tenants/:tenantId/finalize-closure')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Admin closes only after stock, accepted work, claims, charges, receipts, ledger balances and refunds are resolved',
  })
  @ApiCreatedEnvelope(ClosureStateDto)
  finalizeClosure(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: CommercialVersionCommandDto,
  ) {
    return this.lifecycle.finalizeClosure(actor, tenantId, body);
  }

  @Get('plans')
  @RequireOrcaAction('tariff.read')
  @ApiOperation({
    summary: 'List current published service plans and agreement references',
  })
  @ApiOkEnvelope(PlanCatalogDto)
  plansList(@CurrentUser() actor: AuthPrincipal) {
    return this.plans.list(actor);
  }

  @Get('agreements/:id/rates')
  @RequireOrcaAction('tariff.read')
  @ApiOkEnvelope(AgreementRatesDto)
  rates(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.plans.agreementRates(actor, id);
  }

  @Get('agreements/:id/preview')
  @RequireOrcaAction('tariff.read')
  @ApiOkEnvelope(ArtifactDownloadDto)
  @Header('Cache-Control', 'no-store')
  preview(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.plans.preview(actor, id);
  }

  @Get('tenants/:tenantId/contracts/:id/signed-pdf')
  @RequireOrcaAction('contract.read')
  @ApiOkEnvelope(ArtifactDownloadDto)
  @Header('Cache-Control', 'no-store')
  contractPdf(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.contracts.contractEvidence(actor, id, tenantId);
  }

  @Get('signing-requests/:id/original-pdf')
  @RequireOrcaAction('contract.read')
  @ApiOkEnvelope(ArtifactDownloadDto)
  @Header('Cache-Control', 'no-store')
  originalPdf(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.contracts.evidence(actor, id, 'original');
  }

  @Get('published-terms')
  @RequireOrcaAction('tariff.create')
  @ApiOperation({
    summary: 'Admin chooses published plan and tariff versions for agreements',
  })
  @ApiOkEnvelope(PublishedTermsDto)
  terms(@CurrentUser() actor: AuthPrincipal) {
    return this.plans.publishedTerms(actor);
  }

  @Post('plan-changes')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Owner requests next-period plan change after occupied-warehouse validation',
  })
  @ApiCreatedEnvelope(PlanChangeStateDto)
  requestChange(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: RequestPlanChangeDto,
  ) {
    return this.lifecycle.requestPlanChange(actor, body);
  }

  @Post('tenants/:tenantId/plan-changes/:id/schedule')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary: 'Admin schedules the plan request for the next billing period',
  })
  @ApiCreatedEnvelope(PlanChangeStateDto)
  scheduleChange(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.lifecycle.schedulePlanChange(actor, tenantId, id);
  }

  @Post('closure-requests')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Owner stops new intake and requests final settlement; this does not refund or erase stock',
  })
  @ApiCreatedEnvelope(ClosureStateDto)
  requestClosure(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: CommercialVersionCommandDto,
  ) {
    return this.lifecycle.requestClosure(actor, body);
  }

  @Post('tenants/:tenantId/plan-changes/:id/reject')
  @RequireOrcaAction('contract.update')
  @ApiOperation({
    summary:
      'Admin rejects an unapproved request, including an expired one, with version and audit reason',
  })
  @ApiCreatedEnvelope(PlanChangeStateDto)
  rejectChange(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RejectPlanChangeDto,
  ) {
    return this.lifecycle.rejectPlanChange(actor, tenantId, id, body);
  }

  @Post('plan-versions')
  @RequireOrcaAction('tariff.create')
  @ApiOperation({
    summary: 'Admin publishes a new immutable service plan version',
  })
  @ApiCreatedEnvelope(CommercialIdDto)
  createPlan(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: CreatePlanVersionDto,
  ) {
    return this.plans.createVersion(actor, body);
  }

  @Post('agreements')
  @RequireOrcaAction('tariff.create')
  @ApiCreatedEnvelope(PublishedAgreementDto)
  @ApiOperation({
    summary: 'Admin publishes frozen signNow template and tariff references',
  })
  publish(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: PublishAgreementDto,
  ) {
    return this.plans.publishAgreement(actor, body);
  }

  @Get('contracts')
  @RequireOrcaAction('contract.read')
  @ApiOperation({
    summary: 'Read contracts and signing states for the authenticated seller',
  })
  @ApiOkEnvelope(ContractsResponseDto)
  ownContracts(@CurrentUser() actor: AuthPrincipal) {
    return this.contracts.contracts(actor);
  }

  @Get('tenants/:tenantId/contracts')
  @RequireOrcaAction('contract.read')
  @ApiOperation({
    summary: 'Read contract state for an authorized seller resource',
  })
  @ApiOkEnvelope(ContractsResponseDto)
  tenantContracts(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
  ) {
    return this.contracts.contracts(actor, tenantId);
  }

  @Post('signing-requests')
  @RequireOrcaAction('contract.create')
  @ApiCreatedEnvelope(SigningResponseDto)
  @ApiOperation({
    summary:
      'Seller Owner creates one durable signing intent; UUID operationKey is stable across retries',
  })
  start(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: StartSigningDto,
    @Req() request: Request,
  ) {
    return this.contracts.startSigning(actor, body, request.ip);
  }

  @Get('signing-requests/:id')
  @RequireOrcaAction('contract.read')
  @ApiOkEnvelope(SigningResponseDto)
  status(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.contracts.signingStatus(actor, id);
  }

  @Post('signing-requests/:id/session')
  @HttpCode(200)
  @RequireOrcaAction('contract.read')
  @ApiOkEnvelope(SigningSessionDto)
  @ApiOperation({
    summary:
      'Assigned ORCA Admin or current Seller Owner obtains their own 15-minute signing link',
    description:
      'After the Owner signs, 409 SIGNING_WAITING_FOR_ADMIN means the ORCA signer is pending. After the ORCA signer signs, 409 SIGNING_WAITING_FOR_OWNER means the Owner is pending. 409 SIGNING_WAITING_FOR_VERIFICATION means both signatures are awaiting final verification.',
  })
  @Header('Cache-Control', 'no-store')
  session(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.contracts.signingSession(actor, id);
  }

  @Get('signing-requests/:id/signed-pdf')
  @RequireOrcaAction('contract.read')
  @ApiOkEnvelope(ArtifactDownloadDto)
  @Header('Cache-Control', 'no-store')
  signedPdf(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.contracts.evidence(actor, id, 'signed');
  }

  @Get('signing-requests/:id/history')
  @RequireOrcaAction('contract.read')
  @ApiOkEnvelope(ArtifactDownloadDto)
  @Header('Cache-Control', 'no-store')
  history(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.contracts.evidence(actor, id, 'history');
  }

  @Post('mock-payments')
  @HttpCode(200)
  @RequireOrcaAction('demo_payment.create')
  @ApiOperation({
    summary:
      'Development/test only: Owner simulates initial funding and activation for the signed current contract. Idempotent per contract; no real bank payment.',
  })
  @ApiOkEnvelope(MockPaymentResponseDto)
  mockPayment(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: MockOnboardingPaymentDto,
  ) {
    return this.mockPayments.pay(actor, body.contractId);
  }

  @Get('invoices')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary:
      'Read issued invoices with payment state derived from verified allocations',
  })
  @ApiOkEnvelope(InvoicesResponseDto)
  ownInvoices(@CurrentUser() actor: AuthPrincipal) {
    return this.invoices.list(actor);
  }

  @Get('financial-sellers')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary:
      'Platform invoice-resource selector: seller ID/name only, at most 100 rows',
  })
  @ApiOkEnvelope(SellerResourcesDto)
  financialSellers(@CurrentUser() actor: AuthPrincipal) {
    return this.invoices.sellers(actor);
  }

  @Get('quotas')
  @RequireOrcaAction('contract.read')
  @ApiOperation({
    summary:
      'Own effective plan allowances and aggregate warehouse/stock/order read model; observed order count is not an overage charge',
  })
  @ApiOkEnvelope(QuotasResponseDto)
  quotas(@CurrentUser() actor: AuthPrincipal) {
    return this.usage.get(actor);
  }

  @Get('tenants/:tenantId/quotas')
  @RequireOrcaAction('contract.read')
  @ApiOperation({
    summary:
      'Authorized seller quota projection, without stock rows or order financial fields',
  })
  @ApiOkEnvelope(QuotasResponseDto)
  tenantQuotas(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
  ) {
    return this.usage.get(actor, tenantId);
  }
}
