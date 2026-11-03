import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';
import { UploadModule } from '@orca/uploads';

import { SignNowAdapter } from './adapters/signnow.adapter';
import { SignNowHttpClient } from './adapters/signnow-http.client';
import { SignNowPort } from './ports/signnow.port';
import { CommercialOutboxService } from './services/commercial-outbox.service';
import { OnboardingInvoiceService } from './services/onboarding-invoice.service';
import { SigningVerificationService } from './services/signing-verification.service';
import { PlanChangeWorkerService } from './services/plan-change-worker.service';
import { BillingClock } from './services/billing-clock';
import { SignNowReceiptWorkerService } from './services/signnow-receipt-worker.service';
import { SellerActivationWorkerService } from './services/seller-activation-worker.service';
import { ServiceBillingPort } from '@orca/shared';
import { BillingFacade } from './services/billing-facade.service';
import { ServiceBillingOutboxService } from './services/service-billing-outbox.service';
import { BillingCycleWorkerModule } from './billing-cycle-worker.module';
import { PayoutWorkerModule } from './payout-worker.module';

@Module({
  imports: [
    ConfigModule,
    DbModule,
    UploadModule,
    BillingCycleWorkerModule,
    PayoutWorkerModule,
  ],
  providers: [
    BillingClock,
    BillingFacade,
    { provide: ServiceBillingPort, useExisting: BillingFacade },
    ServiceBillingOutboxService,
    SignNowHttpClient,
    SignNowAdapter,
    { provide: SignNowPort, useExisting: SignNowAdapter },
    SigningVerificationService,
    OnboardingInvoiceService,
    PlanChangeWorkerService,
    SignNowReceiptWorkerService,
    CommercialOutboxService,
    SellerActivationWorkerService,
  ],
  exports: [ServiceBillingPort, BillingFacade, PayoutWorkerModule],
})
export class BillingWorkerModule {}
