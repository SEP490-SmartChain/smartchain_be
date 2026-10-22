import { Module } from '@nestjs/common';

import { DbModule } from '@orca/db';

import { ReceiptBillingProducerService } from './services/receipt-billing-producer.service';

@Module({ imports: [DbModule], providers: [ReceiptBillingProducerService] })
export class ReceiptBillingWorkerModule {}
