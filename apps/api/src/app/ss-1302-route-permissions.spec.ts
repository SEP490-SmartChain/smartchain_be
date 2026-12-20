import { OrderLifecycleController } from './orders/order-lifecycle.controller';
import { ClaimsController } from './claims/claims.controller';
import { ClaimEvidenceTasksController } from './claims/claim-evidence-tasks.controller';
import { OrderPolicyController } from './orders/order-policy.controller';
import { PackingController } from './orders/packing.controller';
import { OrderCancellationController } from './orders/order-cancellation.controller';
import { CancellationPutbackController } from './orders/cancellation-putback.controller';
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Type } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Test } from '@nestjs/testing';
import * as ts from 'typescript';

import {
  ApiKeyGuard,
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type AuthRequest,
  type OrcaRole,
} from '@orca/iam';

import { InventoryWorkflowController } from './inventory/inventory-workflow.controller';
import {
  ReturnWorkflowController,
  ReturnWarehousesController,
} from './inventory/return-workflow.controller';
import { LotTraceController } from './inventory/lot-trace.controller';
import { WebhookReportsController } from './platform/webhook-reports.controller';
import { AuthController } from './auth/auth.controller';
import { EmailVerificationController } from './auth/email-verification.controller';
import { PasswordResetController } from './auth/password-reset.controller';
import { RegistrationController } from './auth/registration.controller';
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
import { ServiceTariffsController } from './billing/service-tariffs.controller';
import { InvoicesController } from './billing/invoices.controller';
import { DebtPaymentsController } from './billing/debt-payments.controller';
import { CashWithdrawalController } from './billing/cash-withdrawal.controller';
import { LedgerPayoutController } from './billing/ledger-payout.controller';
import { ProductsController } from './catalog/products.controller';
import { ProductSyncController } from './catalog/product-sync.controller';
import { HealthController } from './health.controller';
import { ApiKeysController } from './iam/api-keys.controller';
import { PlatformStaffController } from './iam/platform-staff.controller';
import { StaffAccountsController } from './iam/staff-accounts.controller';
import { WorkspaceSettingsController } from './iam/workspace-settings.controller';
import { AsnController } from './inbound/asn.controller';
import { AsnPolicyAdjustmentController } from './inbound/asn-policy-adjustment.controller';
import { BinRelocationController } from './inbound/bin-relocation.controller';
import { PutawayController } from './inbound/putaway.controller';
import { PutawayBinOverrideController } from './inbound/putaway-bin-override.controller';
import { ReceiptDiscrepancyController } from './inbound/receipt-discrepancy.controller';
import { ReceiptSessionEvidenceController } from './inbound/receipt-session-evidence.controller';
import { ReceiptEvidenceController } from './inbound/receipt-evidence.controller';
import { ReceiptInspectionController } from './inbound/receipt-inspection.controller';
import { ReceiptReviewController } from './inbound/receipt-review.controller';
import { ReceiptPackagingAiController } from './inbound/receipt-packaging-ai.controller';
import { ReceiptCartonController } from './inbound/receipt-carton.controller';
import { ReceiptStockController } from './inbound/receipt-stock.controller';
import { WarehouseAsnsController } from './inbound/warehouse-asns.controller';
import { InventoryDigestDeliveryController } from './inventory/inventory-digest-delivery.controller';
import { ReceiptNotificationController } from './inbound/receipt-notification.controller';
import { AsnReceiptNotificationEdgeController } from './inbound/asn-receipt-notification-edge.controller';
import { InventoryDetailController } from './inventory/inventory-detail.controller';
import { InventoryExpiryController } from './inventory/inventory-expiry.controller';
import {
  InventoryNotificationSettingsController,
  WarehouseInventoryNotificationSettingsController,
} from './inventory/inventory-notification-settings.controller';
import { InventoryReservationsController } from './inventory/inventory-reservations.controller';
import { DemandForecastController } from './inventory/demand-forecast.controller';
import { InventoryStocksController } from './inventory/inventory-stocks.controller';
import { MobileInboundController } from './inventory/mobile-inbound.controller';
import { OrderIngestController } from './orders/order-ingest.controller';
import { SellerOrdersController } from './orders/seller-orders.controller';
import { SellerWithdrawalController } from './orders/seller-withdrawal.controller';
import { FulfillmentSlaRiskController } from './orders/fulfillment-sla-risk.controller';
import { PickingController } from './orders/picking.controller';
import { PlatformCarrierAccountsController } from './platform/platform-carrier-accounts.controller';
import { PlatformCarrierWebhooksController } from './platform/platform-carrier-webhooks.controller';
import { PlatformCarriersController } from './platform/platform-carriers.controller';
import { PlatformTariffsController } from './platform/platform-tariffs.controller';
import { PlatformRateIntelligenceController } from './platform/platform-rate-intelligence.controller';
import { PlatformRateProposalController } from './platform/platform-rate-proposal.controller';
import { CarrierBreakersController } from './shipments/carrier-breakers.controller';
import { ShipmentsController } from './shipments/shipments.controller';
import { AdminDivisionsController } from './warehouse/admin-divisions.controller';
import { PlatformDashboardController } from './platform/platform-dashboard.controller';
import { ReportsController } from './platform/reports.controller';
import { OperationsExceptionsController } from './platform/operations-exceptions.controller';
import { OperationsExceptionWorklistController } from './platform/operations-exception-worklist.controller';
import { PlatformTenantsController } from './platform/platform-tenants.controller';
import { RulesController } from './rules/rules.controller';
import { UploadsController } from './uploads/uploads.controller';
import { WarehouseController } from './warehouse/warehouse.controller';
import { WarehouseVisualLayoutController } from './warehouse/warehouse-visual-layout.controller';
import { WarehouseLayoutController } from './warehouse/warehouse-layout.controller';
import { SellerNotificationsController } from './webhooks/seller-notifications.controller';
import { SellerNotificationEdgeController } from './webhooks/seller-notification-edge.controller';
import {
  NotificationCenterController,
  RealtimeStreamController,
} from '@orca/fanout';
import { WebhookEndpointController } from './webhooks/webhook-endpoint.controller';

const ROLES: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
];
const OWNER: readonly OrcaRole[] = ['SELLER_OWNER'];
const SELLERS: readonly OrcaRole[] = ['SELLER_OWNER', 'SELLER_STAFF'];
const ADMIN: readonly OrcaRole[] = ['ORCA_ADMIN'];
const MANAGER: readonly OrcaRole[] = ['WAREHOUSE_MANAGER'];
const STAFF: readonly OrcaRole[] = ['WAREHOUSE_STAFF'];
const FINANCIAL: readonly OrcaRole[] = [
  'SELLER_OWNER',
  'ORCA_ADMIN',
  'ORCA_ACCOUNTANT',
];
const CONTRACT_WRITERS: readonly OrcaRole[] = ['SELLER_OWNER', 'ORCA_ADMIN'];
const RECEIVERS: readonly OrcaRole[] = ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'];
const STOCK_NOTIFICATION_MANAGERS: readonly OrcaRole[] = [
  'SELLER_OWNER',
  'OPS_DISPATCHER',
];
const TARIFF_STAFF: readonly OrcaRole[] = ['ORCA_ADMIN', 'ORCA_ACCOUNTANT'];
const SHIPMENT_READERS: readonly OrcaRole[] = [
  'SELLER_OWNER',
  'SELLER_STAFF',
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
];
const INTEGRATION_OPERATORS: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
];
const DIRECTORY: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'SELLER_OWNER',
  'SELLER_STAFF',
];
const warehouseId = '00000000-0000-4000-8000-000000000001';
const sellerId = '00000000-0000-4000-8000-000000000002';

type Gate = readonly OrcaRole[] | 'public' | 'api-key' | 'authenticated';
interface ControllerAudit {
  readonly controller: Type<unknown>;
  readonly methods: Readonly<Record<string, Gate>>;
}

// An independent inventory of transport gates, not a copy of decorator metadata.
// Handler/service restrictions (UC-46/47, self-profile, upload purpose) are
// additionally exercised by their HTTP suites; this suite never invokes handlers.
const AUDIT: readonly ControllerAudit[] = [
  {
    controller: RealtimeStreamController,
    methods: {
      stream: 'authenticated',
    },
  },
  {
    controller: NotificationCenterController,
    methods: {
      getUnreadCount: 'authenticated',
      markAllRead: 'authenticated',
      list: 'authenticated',
      markRead: 'authenticated',
    },
  },
  {
    controller: OperationsExceptionsController,
    methods: {
      list: ['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      detail: ['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      command: ['OPS_DISPATCHER'],
      correctionSource: ['OPS_DISPATCHER'],
      correct: ['OPS_DISPATCHER'],
    },
  },
  {
    controller: OperationsExceptionWorklistController,
    methods: {
      list: ['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
    },
  },
  {
    controller: ClaimsController,
    methods: {
      list: ['SELLER_OWNER', 'OPS_DISPATCHER', 'ORCA_ACCOUNTANT', 'ORCA_ADMIN'],
      get: ['SELLER_OWNER', 'OPS_DISPATCHER', 'ORCA_ACCOUNTANT', 'ORCA_ADMIN'],
      options: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      create: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      investigate: ['OPS_DISPATCHER'],
      decide: ['ORCA_ACCOUNTANT'],
      presign: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      confirm: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      download: [
        'SELLER_OWNER',
        'OPS_DISPATCHER',
        'ORCA_ACCOUNTANT',
        'ORCA_ADMIN',
      ],
      cancel: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    },
  },
  {
    controller: ClaimEvidenceTasksController,
    methods: { list: MANAGER, presign: MANAGER, confirm: MANAGER },
  },
  {
    controller: ReturnWarehousesController,
    methods: { warehouses: OWNER },
  },
  {
    controller: ReturnWorkflowController,
    // UC-105–110: read / request / physical operation / independent approval are distinct gates.
    methods: {
      list: [
        'SELLER_OWNER',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ],
      bins: RECEIVERS,
      label: OWNER,
      eligible: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      pickupDefault: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      request: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      authorize: ['OPS_DISPATCHER'],
      cancel: OWNER,
      arrive: STAFF,
      evidence: STAFF,
      download: [
        'SELLER_OWNER',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ],
      inspect: STAFF,
      review: MANAGER,
      confirm: STAFF,
    },
  },
  {
    controller: LotTraceController,
    methods: {
      forward: ['OPS_DISPATCHER'],
      backward: ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      affected: ['OPS_DISPATCHER'],
      recall: ['OPS_DISPATCHER'],
      notify: ['OPS_DISPATCHER'],
    },
  },
  {
    controller: OrderLifecycleController,
    methods: { correct: OWNER, redispatch: OWNER },
  },
  {
    controller: OrderPolicyController,
    methods: {
      policy: OWNER,
      savePolicy: OWNER,
      dispatchPolicy: OWNER,
      saveDispatchPolicy: OWNER,
      confirm: OWNER,
    },
  },
  {
    controller: PackingController,
    methods: {
      list: RECEIVERS,
      detail: RECEIVERS,
      pack: STAFF,
      options: RECEIVERS,
      create: RECEIVERS,
      sign: STAFF,
      remove: RECEIVERS,
      presignEvidence: STAFF,
      confirmEvidence: STAFF,
      downloadEvidence: RECEIVERS,
    },
  },
  {
    controller: OrderCancellationController,
    methods: {
      candidates: ['OPS_DISPATCHER'],
      request: ['SELLER_OWNER', 'OPS_DISPATCHER'],
      status: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    },
  },
  {
    controller: CancellationPutbackController,
    methods: { list: RECEIVERS, confirm: STAFF },
  },
  {
    controller: PickingController,
    methods: {
      sellers: RECEIVERS,
      list: RECEIVERS,
      backlog: MANAGER,
      preview: MANAGER,
      lines: RECEIVERS,
      create: MANAGER,
      requestStatus: MANAGER,
      confirm: STAFF,
      short: STAFF,
      presignEvidence: STAFF,
      confirmEvidence: STAFF,
      downloadEvidence: RECEIVERS,
      replace: MANAGER,
    },
  },
  {
    controller: FulfillmentSlaRiskController,
    methods: {
      list: MANAGER,
      explain: MANAGER,
    },
  },
  {
    controller: InventoryWorkflowController,
    methods: {
      counts: RECEIVERS,
      // UC-57: only the Manager opens a plan and reads the option lists.
      countOptions: MANAGER,
      createCount: MANAGER,
      assignCount: MANAGER,
      countEvidence: STAFF,
      observe: STAFF,
      reviewCount: MANAGER,
      resnapshot: MANAGER,
      // UC-59: posting a count adjustment is a Manager authority, never Staff.
      postCount: MANAGER,
      disposals: [...OWNER, ...RECEIVERS],
      requestDisposal: OWNER,
      reviewDisposal: MANAGER,
      revoke: OWNER,
      disposalEvidence: STAFF,
      execute: STAFF,
      putbacks: RECEIVERS,
      putbackOptions: MANAGER,
      requestPutback: MANAGER,
      retarget: MANAGER,
      confirm: STAFF,
      countDownload: RECEIVERS,
      disposalDownload: RECEIVERS,
    },
  },
  {
    controller: WebhookReportsController,
    methods: { summary: INTEGRATION_OPERATORS, list: INTEGRATION_OPERATORS },
  },
  {
    controller: ReportsController,
    methods: {
      options: [
        'SELLER_OWNER',
        'SELLER_STAFF',
        'WAREHOUSE_MANAGER',
        'OPS_DISPATCHER',
        'ORCA_ADMIN',
        'ORCA_ACCOUNTANT',
      ],
      seller: SELLERS,
      warehouse: ['WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
      inventory: ['SELLER_OWNER', 'WAREHOUSE_MANAGER'],
      carriers: INTEGRATION_OPERATORS,
      finance: ['ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
      audit: ADMIN,
      technical: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
      observability: INTEGRATION_OPERATORS,
    },
  },
  {
    controller: ReceiptPackagingAiController,
    methods: { availability: STAFF, request: STAFF, get: STAFF, accept: STAFF },
  },
  {
    controller: DebtPaymentsController,
    methods: { create: OWNER, latest: OWNER, get: OWNER },
  },
  {
    controller: CashWithdrawalController,
    methods: {
      workspace: OWNER,
      queue: ['ORCA_ACCOUNTANT'],
      account: ['ORCA_ACCOUNTANT'],
      register: OWNER,
      decideAccount: ['ORCA_ACCOUNTANT'],
      request: OWNER,
      decide: ['ORCA_ACCOUNTANT'],
      evidence: ['ORCA_ACCOUNTANT'],
      transfer: ['ORCA_ACCOUNTANT'],
    },
  },
  {
    controller: LedgerPayoutController,
    methods: {
      closeoutSummary: FINANCIAL,
      closeoutEvidence: ['ORCA_ACCOUNTANT'],
      offset: ['ORCA_ACCOUNTANT'],
      refund: ['ORCA_ACCOUNTANT'],
      summary: FINANCIAL,
      entries: FINANCIAL,
      list: FINANCIAL,
      detail: FINANCIAL,
      pdf: FINANCIAL,
      lines: FINANCIAL,
      createOnDemand: ['ORCA_ACCOUNTANT'],
      send: ['ORCA_ACCOUNTANT'],
      confirm: OWNER,
      dispute: OWNER,
      resolve: ['ORCA_ACCOUNTANT'],
      approve: ['ORCA_ACCOUNTANT'],
      awaitingApproval: ['ORCA_ACCOUNTANT'],
      sellerDirectory: ['ORCA_ACCOUNTANT'],
      evidence: ['ORCA_ACCOUNTANT'],
      pay: ['ORCA_ACCOUNTANT'],
    },
  },
  {
    controller: InvoicesController,
    methods: {
      list: FINANCIAL,
      detail: FINANCIAL,
      lines: FINANCIAL,
      pdf: FINANCIAL,
      payment: OWNER,
      close: ['ORCA_ACCOUNTANT'],
      previewClose: ['ORCA_ACCOUNTANT'],
    },
  },
  {
    controller: CommercialController,
    methods: {
      serviceStatus: CONTRACT_WRITERS,
      mockPayment: OWNER,
      finalizeClosure: CONTRACT_WRITERS,
      plansList: FINANCIAL,
      rates: FINANCIAL,
      preview: FINANCIAL,
      contractPdf: FINANCIAL,
      originalPdf: FINANCIAL,
      terms: ADMIN,
      requestChange: CONTRACT_WRITERS,
      scheduleChange: CONTRACT_WRITERS,
      // contract.update is the transport gate; the lifecycle service additionally requires Admin.
      rejectChange: CONTRACT_WRITERS,
      requestClosure: CONTRACT_WRITERS,
      createPlan: ADMIN,
      publish: ADMIN,
      ownContracts: FINANCIAL,
      tenantContracts: FINANCIAL,
      start: CONTRACT_WRITERS,
      status: FINANCIAL,
      session: FINANCIAL,
      signedPdf: FINANCIAL,
      history: FINANCIAL,
      ownInvoices: FINANCIAL,
      financialSellers: FINANCIAL,
      quotas: FINANCIAL,
      tenantQuotas: FINANCIAL,
    },
  },
  {
    controller: CommercialAdminController,
    methods: {
      pendingInquirySellers: FINANCIAL,
      reconcile: CONTRACT_WRITERS,
      inquire: CONTRACT_WRITERS,
      ownInquiries: FINANCIAL,
      inquiries: CONTRACT_WRITERS,
      custom: CONTRACT_WRITERS,
      signedEvidence: CONTRACT_WRITERS,
      confirm: CONTRACT_WRITERS,
      listInvoices: FINANCIAL,
      bankEvidence: ['ORCA_ACCOUNTANT'],
      bankReceipt: ['ORCA_ACCOUNTANT'],
    },
  },
  { controller: SignNowWebhookController, methods: { receive: 'public' } },
  { controller: SepayWebhookController, methods: { receive: 'public' } },
  {
    controller: CarrierSettlementController,
    methods: {
      upload: ['ORCA_ACCOUNTANT'],
      list: ['ORCA_ACCOUNTANT'],
      records: ['ORCA_ACCOUNTANT'],
      complete: ['ORCA_ACCOUNTANT'],
      match: ['ORCA_ACCOUNTANT'],
      export: ['ORCA_ACCOUNTANT'],
      codAging: ['ORCA_ACCOUNTANT'],
      remittances: ['ORCA_ACCOUNTANT'],
      linkRemittance: ['ORCA_ACCOUNTANT'],
      linkSepay: ['ORCA_ACCOUNTANT'],
      template: ['ORCA_ACCOUNTANT'],
    },
  },
  {
    controller: SlaExceptionsController,
    methods: {
      list: ['ORCA_ADMIN', 'OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      assign: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      retryLabel: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
    },
  },
  {
    controller: CarrierDisputeController,
    methods: {
      open: ['ORCA_ACCOUNTANT'],
      list: ['ORCA_ACCOUNTANT'],
      detail: ['ORCA_ACCOUNTANT'],
      update: ['ORCA_ACCOUNTANT'],
    },
  },
  {
    controller: SepayUnmatchedController,
    methods: {
      list: ['ORCA_ACCOUNTANT'],
      match: ['ORCA_ACCOUNTANT'],
      matchDebt: ['ORCA_ACCOUNTANT'],
    },
  },
  { controller: CarrierWebhookController, methods: { receive: 'public' } },
  { controller: SimulatorWebhookController, methods: { receive: 'public' } },
  {
    controller: ServiceTariffsController,
    methods: {
      list: TARIFF_STAFF,
      create: TARIFF_STAFF,
      update: TARIFF_STAFF,
      publish: TARIFF_STAFF,
      close: TARIFF_STAFF,
    },
  },
  {
    controller: AuthController,
    methods: {
      login: 'public',
      refresh: 'public',
      logout: 'public',
      me: 'authenticated',
    },
  },
  {
    controller: EmailVerificationController,
    methods: { sendVerification: 'public', verifyEmail: 'public' },
  },
  {
    controller: PasswordResetController,
    methods: {
      requestPasswordReset: 'public',
      verifyResetToken: 'public',
      confirmPasswordReset: 'public',
    },
  },
  { controller: RegistrationController, methods: { register: 'public' } },
  { controller: HealthController, methods: { check: 'public' } },
  {
    controller: ProductsController,
    methods: {
      outstanding: OWNER,
      deactivate: OWNER,
      create: OWNER,
      import: OWNER,
      configure: OWNER,
      list: OWNER,
      update: OWNER,
    },
  },
  { controller: ProductSyncController, methods: { sync: 'api-key' } },
  {
    controller: OrderIngestController,
    methods: { ingest: 'api-key', entryOrder: 'api-key', options: 'api-key' },
  },
  {
    controller: SellerWithdrawalController,
    methods: {
      options: OWNER,
      locations: OWNER,
      register: OWNER,
      create: OWNER,
    },
  },
  {
    controller: SellerOrdersController,
    methods: {
      list: SELLERS,
      detail: SELLERS,
      create: OWNER,
      template: OWNER,
      sheetTemplate: OWNER,
      sheetStatus: OWNER,
      createSheet: OWNER,
      locations: OWNER,
      preview: OWNER,
      import: OWNER,
    },
  },
  {
    controller: ApiKeysController,
    methods: { issue: OWNER, list: OWNER, revoke: OWNER },
  },
  {
    controller: PlatformStaffController,
    methods: { list: ADMIN, warehouseOptions: ADMIN, replace: ADMIN },
  },
  {
    controller: StaffAccountsController,
    methods: {
      create: OWNER,
      list: OWNER,
      changeStatus: OWNER,
      updateProfile: 'authenticated',
      acceptInvitation: 'public',
    },
  },
  {
    controller: WorkspaceSettingsController,
    methods: { get: OWNER, update: OWNER },
  },
  {
    controller: AsnController,
    methods: {
      skuOptions: SELLERS,
      warehouseOptions: SELLERS,
      warehouseStorageCapacity: SELLERS,
      submitCheck: SELLERS,
      allocationSuggestion: SELLERS,
      list: SELLERS,
      create: SELLERS,
      get: SELLERS,
      update: SELLERS,
      submit: SELLERS,
      cancel: SELLERS,
    },
  },
  {
    controller: AsnPolicyAdjustmentController,
    methods: { list: MANAGER, apply: MANAGER, verifyRelabel: MANAGER },
  },
  {
    controller: WarehouseAsnsController,
    methods: {
      receiving: DIRECTORY,
      recordCount: STAFF,
      checkIn: STAFF,
      list: DIRECTORY,
      get: DIRECTORY,
    },
  },
  {
    controller: ReceiptDiscrepancyController,
    methods: { get: RECEIVERS, report: STAFF },
  },
  {
    controller: ReceiptEvidenceController,
    methods: {
      list: RECEIVERS,
      presign: STAFF,
      confirm: STAFF,
      download: RECEIVERS,
    },
  },
  {
    controller: ReceiptSessionEvidenceController,
    methods: {
      list: RECEIVERS,
      presign: STAFF,
      confirm: STAFF,
      delete: STAFF,
      download: RECEIVERS,
    },
  },
  {
    controller: ReceiptInspectionController,
    methods: { get: RECEIVERS, propose: STAFF },
  },
  {
    controller: ReceiptReviewController,
    methods: { get: RECEIVERS, decide: MANAGER, finalize: STAFF },
  },
  {
    controller: ReceiptCartonController,
    methods: { get: RECEIVERS, confirm: MANAGER },
  },
  {
    controller: ReceiptStockController,
    methods: { get: RECEIVERS, post: STAFF },
  },
  {
    controller: MobileInboundController,
    methods: {
      lookup: STAFF,
      lookupBin: STAFF,
      presignEvidence: STAFF,
      confirmEvidence: STAFF,
      listEvidence: STAFF,
      startInspection: STAFF,
      submitCount: STAFF,
      preparePutaway: STAFF,
      confirmPutaway: STAFF,
    },
  },
  {
    // UC-42/43: assigned Manager plans/assigns; assigned Staff confirms the storage bin.
    controller: PutawayController,
    methods: {
      waiting: RECEIVERS,
      list: RECEIVERS,
      staffOptions: MANAGER,
      assign: RECEIVERS,
      placementOptions: STAFF,
      placementHistory: MANAGER,
      labels: MANAGER,
      verifyLabels: MANAGER,
      confirm: STAFF,
    },
  },
  {
    controller: PutawayBinOverrideController,
    methods: { options: MANAGER, history: MANAGER, overrideBin: MANAGER },
  },
  {
    // UC-44: relocation stays within the live assigned warehouse scope.
    controller: BinRelocationController,
    methods: { positions: RECEIVERS, bins: RECEIVERS, relocate: RECEIVERS },
  },
  {
    controller: InventoryDetailController,
    methods: {
      shops: ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      positions: [
        'SELLER_OWNER',
        'SELLER_STAFF',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
      ],
      ledger: [
        'SELLER_OWNER',
        'SELLER_STAFF',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
      ],
    },
  },
  {
    controller: InventoryReservationsController,
    methods: { list: [], summary: [], release: [] },
  },
  {
    controller: InventoryStocksController,
    methods: { list: SELLERS, summary: SELLERS, runningLow: SELLERS },
  },
  {
    // UC-164 optional AI: own Seller Owner only; RLS repeats the owner gate.
    controller: DemandForecastController,
    methods: { create: OWNER, list: OWNER, status: OWNER, retry: OWNER },
  },
  {
    controller: InventoryExpiryController,
    methods: {
      list: [
        'SELLER_OWNER',
        'SELLER_STAFF',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
      ],
    },
  },
  {
    controller: InventoryNotificationSettingsController,
    methods: {
      sellers: ['OPS_DISPATCHER'],
      get: STOCK_NOTIFICATION_MANAGERS,
      create: STOCK_NOTIFICATION_MANAGERS,
      update: STOCK_NOTIFICATION_MANAGERS,
    },
  },
  {
    controller: WarehouseInventoryNotificationSettingsController,
    methods: {
      get: STOCK_NOTIFICATION_MANAGERS,
      create: STOCK_NOTIFICATION_MANAGERS,
      update: STOCK_NOTIFICATION_MANAGERS,
    },
  },
  {
    controller: ReceiptNotificationController,
    methods: { pending: OWNER, get: OWNER, claim: OWNER, outcome: OWNER },
  },
  {
    controller: InventoryDigestDeliveryController,
    methods: {
      pending: STOCK_NOTIFICATION_MANAGERS,
      claim: STOCK_NOTIFICATION_MANAGERS,
      outcome: STOCK_NOTIFICATION_MANAGERS,
    },
  },
  {
    controller: PlatformCarrierAccountsController,
    methods: {
      list: ADMIN,
      warehouses: ADMIN,
      create: ADMIN,
      update: ADMIN,
      test: ADMIN,
      revoke: ADMIN,
    },
  },
  {
    controller: PlatformCarrierWebhooksController,
    methods: { list: ADMIN, update: ADMIN },
  },
  {
    controller: PlatformCarriersController,
    methods: {
      listCarriers: ADMIN,
      getCarrierById: ADMIN,
      createCarrier: ADMIN,
      updateCarrier: ADMIN,
      createService: ADMIN,
      updateService: ADMIN,
      listZoneCodes: ADMIN,
      listZones: ADMIN,
      createZone: ADMIN,
      updateZone: ADMIN,
      deleteZone: ADMIN,
    },
  },
  {
    controller: PlatformTariffsController,
    methods: {
      zoneCodes: TARIFF_STAFF,
      services: TARIFF_STAFF,
      listPurchase: TARIFF_STAFF,
      listSeller: TARIFF_STAFF,
      freightMarkup: ADMIN,
      saveFreightMarkup: ADMIN,
      read: TARIFF_STAFF,
      close: TARIFF_STAFF,
    },
  },
  {
    controller: PlatformRateIntelligenceController,
    methods: {
      jobs: TARIFF_STAFF,
      scenarios: TARIFF_STAFF,
      createScenario: TARIFF_STAFF,
      updateScenario: TARIFF_STAFF,
      updateScenarioStatus: TARIFF_STAFF,
      collect: TARIFF_STAFF,
      snapshots: TARIFF_STAFF,
      previewImport: TARIFF_STAFF,
      import: TARIFF_STAFF,
    },
  },
  {
    controller: PlatformRateProposalController,
    methods: {
      quotes: INTEGRATION_OPERATORS,
      alerts: INTEGRATION_OPERATORS,
      list: INTEGRATION_OPERATORS,
      get: INTEGRATION_OPERATORS,
      generate: INTEGRATION_OPERATORS,
      approve: INTEGRATION_OPERATORS,
      remove: INTEGRATION_OPERATORS,
      reject: INTEGRATION_OPERATORS,
    },
  },
  {
    controller: ShipmentsController,
    methods: {
      list: SHIPMENT_READERS,
      detail: SHIPMENT_READERS,
      timeline: SHIPMENT_READERS,
      label: INTEGRATION_OPERATORS,
      cancel: INTEGRATION_OPERATORS,
    },
  },
  {
    controller: CarrierBreakersController,
    methods: { list: INTEGRATION_OPERATORS },
  },
  {
    controller: AdminDivisionsController,
    methods: { provinces: DIRECTORY, wards: DIRECTORY },
  },
  {
    controller: PlatformDashboardController,
    methods: { getOverview: ADMIN, getDashboard: ADMIN },
  },
  {
    controller: PlatformTenantsController,
    methods: {
      listTenants: ADMIN,
      getTenantDetail: ADMIN,
      updateTenantStatus: ADMIN,
    },
  },
  {
    controller: RulesController,
    methods: {
      list: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      simulate: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      create: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      reorder: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      targets: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      get: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      history: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      edit: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      publish: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      disable: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      rollback: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
      remove: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
    },
  },
  {
    controller: UploadsController,
    methods: {
      createUploadUrl: 'authenticated',
      createWorkspaceLogoDownloadUrl: 'authenticated',
      createAvatarDownloadUrl: 'authenticated',
    },
  },
  {
    controller: WarehouseController,
    methods: {
      calendar: DIRECTORY,
      updateCalendar: MANAGER,
      create: ADMIN,
      list: DIRECTORY,
      update: MANAGER,
      setStatus: ADMIN,
      outstanding: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
      downtime: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
      schedule: MANAGER,
    },
  },
  {
    controller: WarehouseVisualLayoutController,
    methods: { read: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'], save: MANAGER },
  },
  {
    controller: WarehouseLayoutController,
    methods: {
      zones: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
      createZone: MANAGER,
      updateZone: MANAGER,
      bins: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
      createBin: MANAGER,
      bulk: MANAGER,
      updateBin: MANAGER,
    },
  },
  {
    // SS-1035 delivery is Owner-only, not an Accountant posting or Staff read.
    controller: SellerNotificationsController,
    methods: {
      refresh: OWNER,
      pending: OWNER,
      get: OWNER,
      claim: OWNER,
      outcome: OWNER,
    },
  },
  {
    // The edge authenticates a dedicated integration key and a scoped delivery ticket.
    controller: SellerNotificationEdgeController,
    methods: { poll: 'public', claim: 'public', outcome: 'public' },
  },
  {
    controller: AsnReceiptNotificationEdgeController,
    methods: { poll: 'public', claim: 'public', outcome: 'public' },
  },
  {
    controller: WebhookEndpointController,
    methods: {
      create: OWNER,
      list: OWNER,
      getById: OWNER,
      update: OWNER,
      delete: OWNER,
      rotateSecret: OWNER,
      testPing: OWNER,
    },
  },
];

function actor(role: OrcaRole): AuthPrincipal {
  const isSeller = role === 'SELLER_OWNER' || role === 'SELLER_STAFF';
  return {
    userId: sellerId,
    sessionId: sellerId,
    tenantId: isSeller ? sellerId : null,
    actorScope: isSeller ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    warehouseIds: [warehouseId],
    email: 'route-audit@example.test',
    fullName: 'Synthetic audit actor',
    phone: null,
    avatarUrl: null,
  };
}

function handler(controller: Type<unknown>, method: string) {
  const value: unknown = Object.getOwnPropertyDescriptor(
    controller.prototype,
    method,
  )?.value;
  if (typeof value !== 'function')
    throw new Error(`Missing route ${controller.name}.${method}`);
  return value;
}

describe('SS-1302 registered API transport gates', () => {
  const reflector = new Reflector();
  const iam = { authenticate: jest.fn() };
  let guard: AuthGuard;
  const resourceGuard = new OrcaActionGuard(reflector);

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [AuthGuard, Reflector, { provide: IamService, useValue: iam }],
    }).compile();
    guard = module.get(AuthGuard);
  });
  beforeEach(() => jest.resetAllMocks());

  it('requires every registered controller to have an audit entry', () => {
    const source = ts.createSourceFile(
      'app.module.ts',
      readFileSync(join(__dirname, 'app.module.ts'), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const registered: string[] = [];
    function visit(node: ts.Node): void {
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText(source) === 'controllers' &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        registered.push(
          ...node.initializer.elements.map((item) => item.getText(source)),
        );
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(registered.length).toBeGreaterThan(0);
    expect(registered.sort()).toEqual(
      AUDIT.map((entry) => entry.controller.name).sort(),
    );
  });

  for (const { controller, methods } of AUDIT) {
    it(`inventories every HTTP handler in ${controller.name}`, () => {
      const routes = Object.getOwnPropertyNames(controller.prototype).filter(
        (name) => {
          const value: unknown = Object.getOwnPropertyDescriptor(
            controller.prototype,
            name,
          )?.value;
          return (
            typeof value === 'function' &&
            Reflect.hasMetadata(METHOD_METADATA, value)
          );
        },
      );
      expect(routes.sort()).toEqual(Object.keys(methods).sort());
    });

    for (const [method, expected] of Object.entries(methods)) {
      it(`enforces seven-role gate ${controller.name}.${method}`, async () => {
        const routeHandler = handler(controller, method);
        const targets = [routeHandler, controller];
        const localGuards =
          reflector.getAllAndMerge<readonly Type<unknown>[]>(
            GUARDS_METADATA,
            targets,
          ) ?? [];
        for (const role of ROLES) {
          const principal = actor(role);
          iam.authenticate.mockResolvedValue(principal);
          const request: AuthRequest = {
            headers: { authorization: 'Bearer synthetic-token' },
            params: { warehouseId, tenantId: sellerId },
          };
          const context = new ExecutionContextHost(
            [request],
            controller,
            routeHandler,
          );
          context.setType('http');
          const activate = async () => {
            await guard.canActivate(context);
            if (localGuards.includes(OrcaActionGuard))
              resourceGuard.canActivate(context);
          };
          if (Array.isArray(expected) && !expected.includes(role)) {
            await expect(activate()).rejects.toMatchObject({
              code: 'AUTH.FORBIDDEN',
            });
          } else {
            await expect(activate()).resolves.toBeUndefined();
          }
        }
        if (expected === 'public' || expected === 'api-key') {
          expect(iam.authenticate).not.toHaveBeenCalled();
          expect(localGuards.includes(ApiKeyGuard)).toBe(
            expected === 'api-key',
          );
        }
      });

      if (expected !== 'public' && expected !== 'api-key') {
        it(`rejects anonymous access to ${controller.name}.${method}`, async () => {
          const context = new ExecutionContextHost(
            [{ headers: {} }],
            controller,
            handler(controller, method),
          );
          context.setType('http');
          await expect(guard.canActivate(context)).rejects.toMatchObject({
            code: 'AUTH.UNAUTHENTICATED',
          });
          expect(iam.authenticate).not.toHaveBeenCalled();
        });
      }
    }
  }
});
