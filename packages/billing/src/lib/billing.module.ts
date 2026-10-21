import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';
import { IamModule } from '@orca/iam';
import { UploadModule } from '@orca/uploads';

import { SignNowAdapter } from './adapters/signnow.adapter';
import { SignNowHttpClient } from './adapters/signnow-http.client';
import { SignNowPort } from './ports/signnow.port';
import { OnboardingInvoiceService } from './services/onboarding-invoice.service';
import { PlanCatalogService } from './services/plan-catalog.service';
import { SellerContractService } from './services/seller-contract.service';
import { MockOnboardingPaymentService } from './services/mock-onboarding-payment.service';
import { BankReceiptService } from './services/bank-receipt.service';
import { CustomContractService } from './services/custom-contract.service';
import { CommercialLifecycleService } from './services/commercial-lifecycle.service';
import { CommercialUsageService } from './services/commercial-usage.service';
import { SigningReconciliationService } from './services/signing-reconciliation.service';
import { SignNowWebhookService } from './services/signnow-webhook.service';
import { SepayWebhookService } from './services/sepay-webhook.service';
import { SepayReconciliationService } from './services/sepay-reconciliation.service';

@Module({
  imports: [ConfigModule, DbModule, IamModule, UploadModule],
  providers: [
    SignNowHttpClient,
    SignNowAdapter,
    { provide: SignNowPort, useExisting: SignNowAdapter },
    PlanCatalogService,
    SellerContractService,
    OnboardingInvoiceService,
    BankReceiptService,
    MockOnboardingPaymentService,
    CustomContractService,
    CommercialLifecycleService,
    CommercialUsageService,
    SignNowWebhookService,
    SepayWebhookService,
    SepayReconciliationService,
    SigningReconciliationService,
  ],
  exports: [
    PlanCatalogService,
    SellerContractService,
    OnboardingInvoiceService,
    SignNowPort,
    BankReceiptService,
    MockOnboardingPaymentService,
    CustomContractService,
    CommercialLifecycleService,
    CommercialUsageService,
    SignNowWebhookService,
    SepayWebhookService,
    SepayReconciliationService,
    SigningReconciliationService,
  ],
})
export class BillingModule {}
