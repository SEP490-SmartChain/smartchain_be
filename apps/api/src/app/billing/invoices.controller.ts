import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
  CloseBillingPeriodDto,
  ClosedBillingPeriodDto,
  InvoiceLineViewDto,
  InvoicePaymentInstructionsDto,
  InvoiceQueryDto,
  InvoiceTargetQueryDto,
  InvoiceQueryService,
  InvoiceSummaryDto,
  MonthlyInvoiceService,
} from '@orca/billing';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';

import { RawResponse } from '../common/http/raw-response.decorator';
import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/billing')
@ApiTags('billing-invoices')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Live financial role and seller scope required')
export class InvoicesController {
  constructor(
    private readonly invoices: InvoiceQueryService,
    private readonly monthly: MonthlyInvoiceService,
  ) {}

  @Get('invoices')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary:
      'Owner own or platform authorized seller invoices, decimal VND and verified payment state',
  })
  @ApiPaginatedEnvelope(InvoiceSummaryDto)
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: InvoiceQueryDto) {
    return this.invoices.list(actor, query);
  }

  @Get('invoices/:id')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary:
      'Read immutable invoice header and live verified payment projection',
  })
  @ApiOkEnvelope(InvoiceSummaryDto)
  detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
  ) {
    return this.invoices.detail(actor, id, query.tenantId);
  }

  @Get('invoices/:id/lines')
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary:
      'Paginated fee lines with original event, adjustment and tariff references, no purchase margin',
  })
  @ApiPaginatedEnvelope(InvoiceLineViewDto)
  lines(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceQueryDto,
  ) {
    return this.invoices.lines(actor, id, query);
  }

  @Get('invoices/:id/pdf')
  @RequireOrcaAction('finance.read')
  @RawResponse()
  @ApiOperation({
    summary: 'Export the scoped issued invoice as a deterministic PDF copy',
  })
  @ApiProduces('application/pdf')
  @ApiResponse({ status: 200, schema: { type: 'string', format: 'binary' } })
  async pdf(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: InvoiceTargetQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const bytes = await this.invoices.pdf(actor, id, query.tenantId);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="invoice-${id}.pdf"`,
    );
    response.send(bytes);
  }

  @Get('invoices/:id/payment-instructions')
  @RequireOrcaAction('finance.read')
  @RequireRoles('SELLER_OWNER')
  @ApiOperation({
    summary:
      'Owner reads outstanding bank-transfer instructions; does not create a receipt or mark paid',
  })
  @ApiOkEnvelope(InvoicePaymentInstructionsDto)
  payment(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.invoices.paymentInstructions(actor, id);
  }

  @Get('tenants/:tenantId/periods/:month/preview')
  @RequireOrcaAction('finance.read')
  @RequireRoles('ORCA_ACCOUNTANT')
  @ApiOperation({
    summary:
      'Accountant previews what closing a seller month would issue (read only)',
  })
  previewClose(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('month') month: string,
  ) {
    return this.monthly.preview(tenantId, month, actor);
  }

  @Post('tenants/:tenantId/periods/close')
  @RequireOrcaAction('finance.create')
  @RequireRoles('ORCA_ACCOUNTANT')
  @ApiOperation({
    summary:
      'Accountant closes a completed seller month; replay returns existing issued documents',
  })
  @ApiCreatedEnvelope(ClosedBillingPeriodDto)
  close(
    @CurrentUser() actor: AuthPrincipal,
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() body: CloseBillingPeriodDto,
  ) {
    return this.monthly.close(tenantId, body.month, actor);
  }
}
