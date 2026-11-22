import { Module, type DynamicModule, type Type } from '@nestjs/common';

import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@orca/db';

import { InventoryWorkflowService } from './services/inventory-workflow.service';
import { ReturnWorkflowService } from './services/return-workflow.service';
import { ReturnStockService } from './services/return-stock.service';
import { LotTraceService } from './services/lot-trace.service';
import { LotRecallService } from './services/lot-recall.service';
import { InventoryRestorationService } from './services/inventory-restoration.service';
import { InventoryClock } from './adapters/inventory-clock';
import { CancellationPutbackService } from './services/cancellation-putback.service';
import { AllocationStockReader } from './services/allocation-stock-reader';
import { PickShortageInventoryService } from './services/pick-shortage-inventory.service';
import { InventoryFacade } from './domain/inventory-facade.types';
import { PrismaInventoryFacade } from './services/prisma-inventory-facade';
import { InventoryReservationRepository } from './repositories/inventory-reservation.repository';
import { InventoryStockRepository } from './repositories/inventory-stock.repository';
import { PrismaInventoryReservationRepository } from './repositories/prisma-inventory-reservation.repository';
import { PrismaInventoryStockRepository } from './repositories/prisma-inventory-stock.repository';
import { InventoryReservationService } from './services/inventory-reservation.service';
import { InventoryService } from './services/inventory.service';
import { InventoryDetailService } from './services/inventory-detail.service';
import { AsnRepository } from './domain/asn.types';
import { PrismaAsnRepository } from './repositories/prisma-asn.repository';
import { AsnService } from './services/asn.service';
import { AsnArrivalService } from './services/asn-arrival.service';
import { ReceiptDiscrepancyService } from './services/receipt-discrepancy.service';
import { ReceiptReviewService } from './services/receipt-review.service';
import { BinRelocationService } from './services/bin-relocation.service';
import { PutawayConfirmationService } from './services/putaway-confirmation.service';
import { PutawayBinOverrideService } from './services/putaway-bin-override.service';
import { ReceiptStockService } from './services/receipt-stock.service';
import { ReceiptFinalizationService } from './services/receipt-finalization.service';
import { ReceiptInspectionService } from './services/receipt-inspection.service';
import { ReceiptCountService } from './services/receipt-count.service';
import { ReceiptEvidenceService } from './services/receipt-evidence.service';
import { ExpiryScanService } from './services/expiry-scan.service';
import { InventoryExpiryService } from './services/inventory-expiry.service';
import { InventoryNotificationSettingsService } from './services/inventory-notification-settings.service';
import { InventoryDigestDeliveryService } from './services/inventory-digest-delivery.service';
import { ReceiptNotificationService } from './services/receipt-notification.service';
import { SalesVelocityService } from './services/sales-velocity.service';
import { AllocationSuggestionService } from './services/allocation-suggestion.service';
import { LowStockScanService } from './services/low-stock-scan.service';
import { ReceiptCartonService } from './services/receipt-carton.service';
import { ReceiptPackagingAiService } from './services/receipt-packaging-ai.service';

/**
 * InventoryModule — public API của package `@orca/inventory`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, ConfigModule],
  controllers: [],
  providers: [
    ReturnWorkflowService,
    ReturnStockService,
    LotTraceService,
    LotRecallService,
    InventoryWorkflowService,
    InventoryRestorationService,

    CancellationPutbackService,
    AllocationStockReader,
    PickShortageInventoryService,
    ReceiptCartonService,
    SalesVelocityService,
    AllocationSuggestionService,
    LowStockScanService,
    ExpiryScanService,
    InventoryExpiryService,
    InventoryNotificationSettingsService,
    InventoryDigestDeliveryService,
    ReceiptNotificationService,
    InventoryDetailService,
    AsnService,
    AsnArrivalService,
    ReceiptCountService,
    ReceiptInspectionService,
    ReceiptDiscrepancyService,
    ReceiptReviewService,
    ReceiptStockService,
    ReceiptFinalizationService,
    PutawayConfirmationService,
    PutawayBinOverrideService,
    BinRelocationService,
    { provide: AsnRepository, useClass: PrismaAsnRepository },
    { provide: InventoryFacade, useClass: PrismaInventoryFacade },
    InventoryService,
    InventoryReservationService,
    InventoryClock,
    {
      provide: InventoryStockRepository,
      useClass: PrismaInventoryStockRepository,
    },
    {
      provide: InventoryReservationRepository,
      useClass: PrismaInventoryReservationRepository,
    },
  ],
  exports: [
    ReturnWorkflowService,
    ReturnStockService,
    LotTraceService,
    LotRecallService,

    CancellationPutbackService,
    PickShortageInventoryService,
    InventoryWorkflowService,
    InventoryRestorationService,
    AllocationStockReader,
    ReceiptCartonService,
    SalesVelocityService,
    AllocationSuggestionService,
    LowStockScanService,
    InventoryExpiryService,
    InventoryNotificationSettingsService,
    InventoryDigestDeliveryService,
    ReceiptNotificationService,
    ExpiryScanService,
    InventoryService,
    InventoryReservationService,
    InventoryFacade,
    InventoryDetailService,
    AsnService,
    AsnArrivalService,
    ReceiptCountService,
    ReceiptInspectionService,
    ReceiptDiscrepancyService,
    ReceiptReviewService,
    ReceiptStockService,
    ReceiptFinalizationService,
    PutawayConfirmationService,
    PutawayBinOverrideService,
    BinRelocationService,
  ],
})
export class InventoryModule {
  /** Composition root supplies optional inference without inventory → platform imports. */
  static withReceivingAssistance(
    storageModule: Type<unknown>,
    aiModule: Type<unknown>,
  ): DynamicModule {
    const evidence = this.withEvidenceStorage(storageModule);
    return {
      ...evidence,
      imports: [storageModule, aiModule],
      providers: [ReceiptEvidenceService, ReceiptPackagingAiService],
      exports: [ReceiptEvidenceService, ReceiptPackagingAiService],
    };
  }
  /** Composition root supplies generic storage ports without a domain-to-uploads dependency. */
  static withEvidenceStorage(storageModule: Type<unknown>): DynamicModule {
    return {
      module: InventoryModule,
      imports: [storageModule],
      providers: [ReceiptEvidenceService],
      exports: [ReceiptEvidenceService],
    };
  }
}
