import { BillingNotificationSource } from './services/billing-notification-source';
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
import { ServiceTariffService } from './services/service-tariff.service';
import { BillingClock } from './services/billing-clock';
import { InvoiceQueryService } from './services/invoice-query.service';
import { MonthlyInvoiceService } from './services/monthly-invoice.service';
import { DebtPaymentService } from './services/debt-payment.service';
import { LedgerQueryService } from './services/ledger-query.service';
import { PayoutQueryService } from './services/payout-query.service';
import { OnDemandPayoutService } from './services/on-demand-payout.service';
import { PayoutCommandService } from './services/payout-command.service';
import { CloseoutSettlementService } from './services/closeout-settlement.service';
import { CashWithdrawalService } from './services/cash-withdrawal.service';

@Module({
  imports: [ConfigModule, DbModule, IamModule, UploadModule],
  providers: [
    CashWithdrawalService,
    BillingNotificationSource,
    LedgerQueryService,
    DebtPaymentService,
    PayoutQueryService,
    PayoutCommandService,
    OnDemandPayoutService,
    CloseoutSettlementService,
    BillingClock,
    InvoiceQueryService,
    MonthlyInvoiceService,
    ServiceTariffService,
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
    CashWithdrawalService,
    BillingNotificationSource,
    CloseoutSettlementService,
    LedgerQueryService,
    DebtPaymentService,
    PayoutQueryService,
    PayoutCommandService,
    OnDemandPayoutService,
    InvoiceQueryService,
    MonthlyInvoiceService,
    ServiceTariffService,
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
