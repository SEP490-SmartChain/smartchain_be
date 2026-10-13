import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';
import { UploadModule } from '@smartchain/uploads';

import { SignNowAdapter } from './adapters/signnow.adapter';
import { SignNowHttpClient } from './adapters/signnow-http.client';
import { SignNowPort } from './ports/signnow.port';
import { CommercialOutboxService } from './services/commercial-outbox.service';
import { OnboardingInvoiceService } from './services/onboarding-invoice.service';
import { SigningVerificationService } from './services/signing-verification.service';
import { PlanChangeWorkerService } from './services/plan-change-worker.service';
import { SignNowReceiptWorkerService } from './services/signnow-receipt-worker.service';

@Module({
  imports: [ConfigModule, DbModule, UploadModule],
  providers: [
    SignNowHttpClient,
    SignNowAdapter,
    { provide: SignNowPort, useExisting: SignNowAdapter },
    SigningVerificationService,
    OnboardingInvoiceService,
    PlanChangeWorkerService,
    SignNowReceiptWorkerService,
    CommercialOutboxService,
  ],
})
export class BillingWorkerModule {}
