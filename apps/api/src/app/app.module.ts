import { InventoryWorkflowController } from './inventory/inventory-workflow.controller';
import { MobileInboundController } from './inventory/mobile-inbound.controller';
import { MobileInboundServiceAdapter } from './inventory/mobile-inbound.service-adapter';
import {
  ReturnWorkflowController,
  ReturnWarehousesController,
} from './inventory/return-workflow.controller';
import { LotTraceController } from './inventory/lot-trace.controller';
import { OrderLifecycleController } from './orders/order-lifecycle.controller';
import { OrderPolicyController } from './orders/order-policy.controller';
import { PackingController } from './orders/packing.controller';
import { OrderCancellationController } from './orders/order-cancellation.controller';
import { CancellationPutbackController } from './orders/cancellation-putback.controller';
import { SellerNotificationsController } from './webhooks/seller-notifications.controller';
import { SellerNotificationEdgeController } from './webhooks/seller-notification-edge.controller';
import { PlatformStaffController } from './iam/platform-staff.controller';
import { FulfillmentSlaRiskController } from './orders/fulfillment-sla-risk.controller';
import { PickingController } from './orders/picking.controller';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import { ReportsController } from './platform/reports.controller';
import { WebhookReportsController } from './platform/webhook-reports.controller';
import { TechnicalTelemetryInterceptor } from './common/http/technical-telemetry.interceptor';
import { LoggerModule } from 'nestjs-pino';

import { BullModule } from '@nestjs/bullmq';
import { AllocationModule } from '@orca/allocation';
import { ClaimsController } from './claims/claims.controller';
import { ClaimEvidenceTasksController } from './claims/claim-evidence-tasks.controller';
import {
  BillingModule,
  BillingNotificationSource,
  InvoiceQueryService,
  PayoutQueryService,
} from '@orca/billing';
import { ServiceTariffsController } from './billing/service-tariffs.controller';
import { InvoicesController } from './billing/invoices.controller';
import { DebtPaymentsController } from './billing/debt-payments.controller';
import { LedgerPayoutController } from './billing/ledger-payout.controller';
import { CashWithdrawalController } from './billing/cash-withdrawal.controller';
import { CatalogModule } from '@orca/catalog';
import { DbModule, PrismaService } from '@orca/db';
import { DispatchModule } from '@orca/dispatch';
import { ShipmentsController } from './shipments/shipments.controller';
import { CarrierBreakersController } from './shipments/carrier-breakers.controller';
import {
  FanoutModule,
  NotificationCenterController,
  RealtimeStreamController,
  SellerNotificationEdgeService,
  SellerNotificationService,
} from '@orca/fanout';
import { AuthGuard, IamModule } from '@orca/iam';
import {
  AsnReceiptNotificationEdgeService,
  InventoryClock,
  InventoryModule,
  PUTAWAY_QUEUE,
  PutawayPlanningQueue,
  ReceiptNotificationService,
} from '@orca/inventory';
import { OrdersModule, OrderNotificationSource } from '@orca/orders';
import {
  AiGatewayModule,
  FulfillmentSlaRiskExplanationModule,
  FulfillmentSlaRiskProviderModule,
  PlatformModule,
  OperationsExceptionService,
} from '@orca/platform';
import { OperationsRecoveryPort, OperationsCorrectionPort } from '@orca/shared';
import { OperationsRecoveryAdapter } from './platform/operations-recovery.adapter';
import { OperationsExceptionsController } from './platform/operations-exceptions.controller';
import { OperationsExceptionWorklistController } from './platform/operations-exception-worklist.controller';
import { RatingModule } from '@orca/rating';
import { ReconciliationModule } from '@orca/reconciliation';
import { RulesModule } from '@orca/rules';
import { createBullAsyncOptions } from '@orca/shared';
import { TrackingModule } from '@orca/tracking';
import { UploadModule } from '@orca/uploads';

import { RulesController } from './rules/rules.controller';
import { CommercialController } from './billing/commercial.controller';
import { CommercialAdminController } from './billing/commercial-admin.controller';
import { SepayWebhookController } from './billing/sepay-webhook.controller';
import { SepayUnmatchedController } from './billing/sepay-unmatched.controller';
import { CarrierDisputeController } from './reconciliation/carrier-dispute.controller';
import { SlaExceptionsController } from './shipments/sla-exceptions.controller';
import { CarrierSettlementController } from './reconciliation/carrier-settlement.controller';
import { SignNowWebhookController } from './billing/signnow-webhook.controller';
import {
  CarrierWebhookController,
  SimulatorWebhookController,
} from './tracking/carrier-webhook.controller';

import { AuthController } from './auth/auth.controller';
import { EmailVerificationController } from './auth/email-verification.controller';
import { PasswordResetController } from './auth/password-reset.controller';
import { RegistrationController } from './auth/registration.controller';
import { PlatformCarrierAccountsController } from './platform/platform-carrier-accounts.controller';
import { PlatformCarrierWebhooksController } from './platform/platform-carrier-webhooks.controller';
import { ProductSyncController } from './catalog/product-sync.controller';
import { ProductsController } from './catalog/products.controller';
import { ApiKeysController } from './iam/api-keys.controller';
import { OrderIngestController } from './orders/order-ingest.controller';
import { SellerFreightApiModule } from './orders/seller-freight';
import { SellerOrdersController } from './orders/seller-orders.controller';
import { SellerWithdrawalController } from './orders/seller-withdrawal.controller';
import { StaffAccountsController } from './iam/staff-accounts.controller';
import { WorkspaceSettingsController } from './iam/workspace-settings.controller';
import { InventoryReservationsController } from './inventory/inventory-reservations.controller';
import { InventoryStocksController } from './inventory/inventory-stocks.controller';
import { DemandForecastController } from './inventory/demand-forecast.controller';
import { DemandForecastApiModule } from '@orca/inventory';
import { InventoryDetailController } from './inventory/inventory-detail.controller';
import { InventoryExpiryController } from './inventory/inventory-expiry.controller';
import { InventoryNotificationSettingsController } from './inventory/inventory-notification-settings.controller';
import { WarehouseInventoryNotificationSettingsController } from './inventory/inventory-notification-settings.controller';
import { InventoryDigestDeliveryController } from './inventory/inventory-digest-delivery.controller';
import { ReceiptNotificationController } from './inbound/receipt-notification.controller';
import { AsnReceiptNotificationEdgeController } from './inbound/asn-receipt-notification-edge.controller';
import { WarehouseController } from './warehouse/warehouse.controller';
import { AdminDivisionsController } from './warehouse/admin-divisions.controller';
import { WarehouseVisualLayoutController } from './warehouse/warehouse-visual-layout.controller';
import { WarehouseLayoutController } from './warehouse/warehouse-layout.controller';
import { WebhookEndpointController } from './webhooks/webhook-endpoint.controller';

import { HealthController } from './health.controller';
import { PlatformCarriersController } from './platform/platform-carriers.controller';
import { PlatformTariffsController } from './platform/platform-tariffs.controller';
import { PlatformRateIntelligenceController } from './platform/platform-rate-intelligence.controller';
import { PlatformRateProposalController } from './platform/platform-rate-proposal.controller';
import { PlatformDashboardController } from './platform/platform-dashboard.controller';
import { PlatformTenantsController } from './platform/platform-tenants.controller';
import { UploadsController } from './uploads/uploads.controller';
import { WarehouseAsnsController } from './inbound/warehouse-asns.controller';
import { ReceiptDiscrepancyController } from './inbound/receipt-discrepancy.controller';
import { AsnPolicyAdjustmentController } from './inbound/asn-policy-adjustment.controller';
import { ReceiptReviewController } from './inbound/receipt-review.controller';
import { ReceiptCartonController } from './inbound/receipt-carton.controller';
import { ReceiptPackagingAiController } from './inbound/receipt-packaging-ai.controller';
import { BinRelocationController } from './inbound/bin-relocation.controller';
import { PutawayController } from './inbound/putaway.controller';
import { PutawayBinOverrideController } from './inbound/putaway-bin-override.controller';
import { ReceiptStockController } from './inbound/receipt-stock.controller';
import { ReceiptInspectionController } from './inbound/receipt-inspection.controller';
import { ReceiptSessionEvidenceController } from './inbound/receipt-session-evidence.controller';
import { ReceiptEvidenceController } from './inbound/receipt-evidence.controller';
import { AsnController } from './inbound/asn.controller';
import { HttpExceptionFilter } from './common/http/http-exception.filter';
import { TransformInterceptor } from './common/http/transform.interceptor';
import { I18nModule } from './common/i18n/i18n.module';
import {
  environmentSchema,
  environmentValidationOptions,
} from './config/environment.schema';
import { createLoggerParams } from './config/logger.config';

/**
 * apps/api — composition root đồng bộ.
 *
 * Chỉ *lắp ghép* feature library, không chứa nghiệp vụ. Xác thực JWT, RBAC,
 * validate DTO, set RLS tenant context, ghi command + outbox rồi đẩy job BullMQ.
 * KHÔNG gọi API 3PL trong đường đi của request — việc đó thuộc `apps/worker`.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: environmentSchema,
      validationOptions: environmentValidationOptions,
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: createLoggerParams,
    }),
    BullModule.forRootAsync(createBullAsyncOptions()),
    BullModule.registerQueue({ name: PUTAWAY_QUEUE }),
    DemandForecastApiModule,
    I18nModule,
    DbModule,
    IamModule,
    BillingModule,
    CatalogModule,
    InventoryModule.withReceivingAssistance(UploadModule, AiGatewayModule),
    RulesModule.register({
      imports: [CatalogModule, AllocationModule, RatingModule],
    }),
    RatingModule,
    OrdersModule,
    AllocationModule.withEvidenceStorage(UploadModule),
    DispatchModule.register({ imports: [UploadModule] }),
    TrackingModule.withExplanation(
      FulfillmentSlaRiskProviderModule,
      FulfillmentSlaRiskExplanationModule,
    ),
    FanoutModule,
    ReconciliationModule.withClaimsStorage(UploadModule),
    UploadModule,
    PlatformModule,
    SellerFreightApiModule,
  ],
  controllers: [
    OperationsExceptionsController,
    OperationsExceptionWorklistController,
    ClaimEvidenceTasksController,
    ClaimsController,
    InventoryWorkflowController,
    ReturnWorkflowController,
    ReturnWarehousesController,
    LotTraceController,
    OrderLifecycleController,
    OrderPolicyController,
    PackingController,
    OrderCancellationController,
    CancellationPutbackController,
    SellerNotificationsController,
    SellerNotificationEdgeController,
    PickingController,
    FulfillmentSlaRiskController,
    ReportsController,
    WebhookReportsController,
    ReceiptPackagingAiController,
    InvoicesController,
    LedgerPayoutController,
    CashWithdrawalController,
    DebtPaymentsController,
    ServiceTariffsController,
    CommercialController,
    CommercialAdminController,
    SignNowWebhookController,
    SepayWebhookController,
    SepayUnmatchedController,
    CarrierSettlementController,
    CarrierDisputeController,
    SlaExceptionsController,
    CarrierWebhookController,
    SimulatorWebhookController,
    ShipmentsController,
    CarrierBreakersController,
    RulesController,
    HealthController,
    PlatformTenantsController,
    PlatformCarriersController,
    PlatformTariffsController,
    PlatformRateIntelligenceController,
    PlatformRateProposalController,
    PlatformCarrierAccountsController,
    PlatformCarrierWebhooksController,
    PlatformDashboardController,
    AuthController,
    RegistrationController,
    EmailVerificationController,
    StaffAccountsController,
    PlatformStaffController,
    ApiKeysController,
    OrderIngestController,
    SellerOrdersController,
    SellerWithdrawalController,
    WorkspaceSettingsController,
    WarehouseController,
    AdminDivisionsController,
    WarehouseLayoutController,
    WarehouseVisualLayoutController,
    PasswordResetController,
    WebhookEndpointController,
    ProductsController,
    InventoryReservationsController,
    InventoryStocksController,
    DemandForecastController,
    InventoryDetailController,
    InventoryExpiryController,
    InventoryNotificationSettingsController,
    WarehouseInventoryNotificationSettingsController,
    InventoryDigestDeliveryController,
    ReceiptNotificationController,
    AsnReceiptNotificationEdgeController,
    ProductSyncController,
    UploadsController,
    AsnController,
    WarehouseAsnsController,
    ReceiptEvidenceController,
    ReceiptSessionEvidenceController,
    ReceiptInspectionController,
    ReceiptDiscrepancyController,
    ReceiptReviewController,
    AsnPolicyAdjustmentController,
    ReceiptCartonController,
    ReceiptStockController,
    PutawayController,
    PutawayBinOverrideController,
    BinRelocationController,
    MobileInboundController,
    RealtimeStreamController,
    NotificationCenterController,
  ],
  providers: [
    {
      provide: AsnReceiptNotificationEdgeService,
      inject: [PrismaService, ReceiptNotificationService, ConfigService],
      useFactory: (
        db: PrismaService,
        notices: ReceiptNotificationService,
        config: ConfigService,
      ) =>
        new AsnReceiptNotificationEdgeService(db, notices, {
          accessKey: config.get<string>('ORCA_ASN_NOTIFICATION_EDGE_KEY') ?? '',
          ticketKey:
            config.get<string>('ORCA_ASN_NOTIFICATION_TICKET_KEY') ?? '',
          eligibleFrom:
            config.get<string>('ORCA_ASN_NOTIFICATION_EDGE_FROM') ?? '',
          allowedTenantId:
            config
              .get<string>('ORCA_ASN_NOTIFICATION_EDGE_TENANT_ID')
              ?.toLowerCase() || null,
        }),
    },
    {
      provide: SellerNotificationEdgeService,
      inject: [
        PrismaService,
        SellerNotificationService,
        InvoiceQueryService,
        PayoutQueryService,
        ConfigService,
      ],
      useFactory: (
        db: PrismaService,
        notices: SellerNotificationService,
        invoices: InvoiceQueryService,
        payouts: PayoutQueryService,
        config: ConfigService,
      ) =>
        new SellerNotificationEdgeService(
          db,
          notices,
          (context, kind, id) =>
            (kind === 'invoice' ? invoices : payouts).pdfForNotification(
              context,
              id,
            ),
          config.get<string>('ORCA_SELLER_NOTIFICATION_EDGE_KEY') ?? '',
          config.get<string>('JWT_ACCESS_SECRET') ?? '',
          config
            .get<string>('ORCA_SELLER_NOTIFICATION_EDGE_TENANT_ID')
            ?.toLowerCase() || null,
        ),
    },
    OperationsExceptionService,
    { provide: OperationsRecoveryPort, useClass: OperationsRecoveryAdapter },
    { provide: OperationsCorrectionPort, useExisting: OperationsRecoveryPort },
    {
      provide: SellerNotificationService,
      inject: [
        PrismaService,
        BillingNotificationSource,
        OrderNotificationSource,
        ConfigService,
      ],
      useFactory: (
        db: PrismaService,
        billing: BillingNotificationSource,
        orders: OrderNotificationSource,
        config: ConfigService,
      ) =>
        new SellerNotificationService(
          db,
          [billing, orders],
          config.get<string>('SELLER_PORTAL_URL') ?? '',
        ),
    },
    InventoryClock,
    PutawayPlanningQueue,
    MobileInboundServiceAdapter,
    { provide: APP_INTERCEPTOR, useClass: TechnicalTelemetryInterceptor },
    { provide: APP_GUARD, useClass: AuthGuard },
    {
      provide: APP_INTERCEPTOR,
      useClass: TransformInterceptor,
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
  ],
})
export class AppModule {}
