-- ORCA SRS 2026-10-02. Additive transition; never apply to production from this task.
BEGIN;
SET LOCAL lock_timeout = '10s';
-- CreateEnum
CREATE TYPE "OwnershipScope" AS ENUM ('PLATFORM', 'LEGACY_TENANT');

-- CreateEnum
CREATE TYPE "StockPositionKind" AS ENUM ('LOT_BIN', 'LEGACY_UNMAPPED');

-- CreateEnum
CREATE TYPE "StockState" AS ENUM ('RECEIVING', 'SELLABLE', 'QUARANTINE');

-- CreateEnum
CREATE TYPE "SellerServiceStatus" AS ENUM ('PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "OrderKind" AS ENUM ('SALES', 'WITHDRAWAL');

-- CreateEnum
CREATE TYPE "RuleKind" AS ENUM ('ALLOCATION', 'CARRIER');

-- CreateEnum
CREATE TYPE "ShipmentDirection" AS ENUM ('OUTBOUND', 'RETURN');

-- CreateEnum
CREATE TYPE "BookingState" AS ENUM ('INTENT', 'REQUESTED', 'UNKNOWN', 'CONFIRMED', 'CANCEL_REQUESTED', 'CANCEL_UNKNOWN', 'CANCELLED', 'FAILED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "TariffStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateEnum
CREATE TYPE "ActorScope" AS ENUM ('TENANT', 'PLATFORM', 'SYSTEM');

-- CreateEnum
CREATE TYPE "IdempotencyState" AS ENUM ('PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "ContractKind" AS ENUM ('STANDARD', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('DRAFT', 'ACCEPTED', 'CONFIRMED', 'TERMINATING', 'TERMINATED');

-- CreateEnum
CREATE TYPE "WarehouseZoneType" AS ENUM ('RECEIVING', 'STORAGE', 'PACKING', 'QUARANTINE');

-- CreateEnum
CREATE TYPE "LotStatus" AS ENUM ('SELLABLE', 'NEAR_EXPIRY', 'QUARANTINE', 'NEAR_EXPIRY_LOCKED', 'EXPIRED', 'RECALLED');

-- CreateEnum
CREATE TYPE "InboundShipmentStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'ARRIVED', 'RECEIVING', 'DISCREPANCY', 'READY_FOR_PUTAWAY', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReceivingQCState" AS ENUM ('PENDING', 'REVIEW_REQUIRED', 'APPROVED');

-- CreateEnum
CREATE TYPE "QCResultStatus" AS ENUM ('PROPOSED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PutawayTaskKind" AS ENUM ('INBOUND', 'PUTBACK', 'RETURN', 'RELOCATION');

-- CreateEnum
CREATE TYPE "PutawayTaskStatus" AS ENUM ('OPEN', 'ASSIGNED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PickWaveStatus" AS ENUM ('PLANNED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'EXCEPTION');

-- CreateEnum
CREATE TYPE "ManifestStatus" AS ENUM ('DRAFT', 'SIGNED');

-- CreateEnum
CREATE TYPE "CarrierAccountStatus" AS ENUM ('UNVERIFIED', 'CONNECTED', 'FAILED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ReturnKind" AS ENUM ('FAILED_DELIVERY', 'POST_DELIVERY');

-- CreateEnum
CREATE TYPE "ReturnStatus" AS ENUM ('REQUESTED', 'AUTHORIZED', 'IN_TRANSIT', 'ARRIVED', 'INSPECTING', 'REVIEW_PENDING', 'RESTOCKED', 'QUARANTINED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "ReturnClassification" AS ENUM ('PENDING', 'ACCEPTED', 'DAMAGED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "StockDispositionAction" AS ENUM ('WITHDRAW', 'DESTROY', 'RETURN_TO_SELLER');

-- CreateEnum
CREATE TYPE "CycleCountStatus" AS ENUM ('PLANNED', 'COUNTING', 'REVIEW', 'APPROVED', 'POSTED');

-- CreateEnum
CREATE TYPE "CountReviewStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ClaimResponsibility" AS ENUM ('ORCA_WAREHOUSE', 'CARRIER', 'SELLER');

-- CreateEnum
CREATE TYPE "ClaimStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'APPROVED', 'REJECTED', 'CREDITED');

-- CreateEnum
CREATE TYPE "InvoiceDocumentType" AS ENUM ('ONBOARDING', 'PLAN', 'SERVICE', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED');

-- CreateEnum
CREATE TYPE "LedgerAccountKind" AS ENUM ('OPERATING', 'DEPOSIT');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('FEE', 'COD_CREDIT', 'PAYMENT', 'CLAIM_CREDIT', 'ADJUST', 'PAYOUT', 'DEPOSIT_OFFSET', 'DEPOSIT_REFUND');

-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('PLAN_FEE', 'DEPOSIT', 'DEBT', 'CLOSEOUT');

-- CreateEnum
CREATE TYPE "PaymentObligationStatus" AS ENUM ('OPEN', 'PARTIAL', 'SATISFIED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'VERIFYING', 'VERIFIED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PaymentNotificationState" AS ENUM ('RECEIVED', 'VERIFIED', 'REJECTED', 'PROCESSED');

-- CreateEnum
CREATE TYPE "PayoutStatementStatus" AS ENUM ('DRAFT', 'SENT', 'CONFIRMED', 'AUTO_CONFIRMED', 'APPROVED', 'PAID');

-- CreateEnum
CREATE TYPE "PayoutLineStatus" AS ENUM ('ELIGIBLE', 'DISPUTED', 'CONFIRMED', 'PAID', 'DEFERRED');

-- CreateEnum
CREATE TYPE "PayoutDisputeStatus" AS ENUM ('OPEN', 'RESOLVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PayoutTransferKind" AS ENUM ('WEEKLY', 'DEPOSIT_REFUND');

-- CreateEnum
CREATE TYPE "PayoutTransferStatus" AS ENUM ('PREPARED', 'CONFIRMED', 'FAILED');

-- CreateEnum
CREATE TYPE "RemittanceBasis" AS ENUM ('GROSS', 'NET_OF_FREIGHT');

-- CreateEnum
CREATE TYPE "OperationalExceptionStatus" AS ENUM ('OPEN', 'ASSIGNED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "AISuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'APPLIED');

-- AlterEnum

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- DropForeignKey
ALTER TABLE "user_tokens" DROP CONSTRAINT "user_tokens_user_id_fkey";

-- DropForeignKey
ALTER TABLE "user_permissions" DROP CONSTRAINT "user_permissions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "user_roles" DROP CONSTRAINT "user_roles_user_id_fkey";

-- DropForeignKey
ALTER TABLE "refresh_tokens" DROP CONSTRAINT "refresh_tokens_user_id_fkey";

-- DropForeignKey
ALTER TABLE "webhook_deliveries" DROP CONSTRAINT "webhook_deliveries_endpoint_id_fkey";

-- DropForeignKey
ALTER TABLE "webhook_deliveries" DROP CONSTRAINT "webhook_deliveries_event_id_fkey";

-- DropForeignKey
ALTER TABLE "warehouses" DROP CONSTRAINT "warehouses_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "warehouse_blackouts" DROP CONSTRAINT "warehouse_blackouts_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "warehouse_carrier_credentials" DROP CONSTRAINT "warehouse_carrier_credentials_credential_id_fkey";

-- DropForeignKey
ALTER TABLE "inventory_stocks" DROP CONSTRAINT "inventory_stocks_product_id_fkey";

-- DropForeignKey
ALTER TABLE "inventory_reservations" DROP CONSTRAINT "inventory_reservations_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "inventory_reservations" DROP CONSTRAINT "inventory_reservations_product_id_fkey";

-- DropForeignKey
ALTER TABLE "inventory_transactions" DROP CONSTRAINT "inventory_transactions_product_id_fkey";

-- DropForeignKey
ALTER TABLE "routing_rules" DROP CONSTRAINT "routing_rules_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "routing_rule_versions" DROP CONSTRAINT "routing_rule_versions_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "routing_rule_versions" DROP CONSTRAINT "routing_rule_versions_created_by_fkey";

-- DropForeignKey
ALTER TABLE "rule_simulation_logs" DROP CONSTRAINT "rule_simulation_logs_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "rule_simulation_logs" DROP CONSTRAINT "rule_simulation_logs_created_by_fkey";

-- DropForeignKey
ALTER TABLE "fallback_chains" DROP CONSTRAINT "fallback_chains_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_order_id_fkey";

-- DropForeignKey
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_product_id_fkey";

-- DropForeignKey
ALTER TABLE "fulfillment_orders" DROP CONSTRAINT "fulfillment_orders_parent_order_id_fkey";

-- DropForeignKey
ALTER TABLE "fulfillment_order_items" DROP CONSTRAINT "fulfillment_order_items_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "fulfillment_order_items" DROP CONSTRAINT "fulfillment_order_items_product_id_fkey";

-- DropForeignKey
ALTER TABLE "order_status_history" DROP CONSTRAINT "order_status_history_order_id_fkey";

-- DropForeignKey
ALTER TABLE "order_status_history" DROP CONSTRAINT "order_status_history_changed_by_fkey";

-- DropForeignKey
ALTER TABLE "rate_quotes" DROP CONSTRAINT "rate_quotes_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_decisions" DROP CONSTRAINT "dispatch_decisions_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_decisions" DROP CONSTRAINT "dispatch_decisions_selected_carrier_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_decisions" DROP CONSTRAINT "dispatch_decisions_selected_service_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_decisions" DROP CONSTRAINT "dispatch_decisions_selected_credential_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_attempts" DROP CONSTRAINT "dispatch_attempts_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "dispatch_attempts" DROP CONSTRAINT "dispatch_attempts_credential_id_fkey";

-- DropForeignKey
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_credential_id_fkey";

-- DropForeignKey
ALTER TABLE "tracking_events" DROP CONSTRAINT "tracking_events_shipment_id_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_batches" DROP CONSTRAINT "reconciliation_batches_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_batches" DROP CONSTRAINT "reconciliation_batches_uploaded_by_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_records" DROP CONSTRAINT "reconciliation_records_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_records" DROP CONSTRAINT "reconciliation_records_shipment_id_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_match_overrides" DROP CONSTRAINT "reconciliation_match_overrides_record_id_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_match_overrides" DROP CONSTRAINT "reconciliation_match_overrides_shipment_id_fkey";

-- DropForeignKey
ALTER TABLE "reconciliation_match_overrides" DROP CONSTRAINT "reconciliation_match_overrides_matched_by_fkey";

-- DropForeignKey
ALTER TABLE "dispute_tickets" DROP CONSTRAINT "dispute_tickets_created_by_fkey";

-- DropForeignKey
ALTER TABLE "dispute_ticket_items" DROP CONSTRAINT "dispute_ticket_items_ticket_id_fkey";

-- DropForeignKey
ALTER TABLE "dispute_ticket_items" DROP CONSTRAINT "dispute_ticket_items_record_id_fkey";

-- DropForeignKey
ALTER TABLE "integration_failures" DROP CONSTRAINT "integration_failures_fulfillment_order_id_fkey";

-- DropForeignKey
ALTER TABLE "outbox_events" DROP CONSTRAINT "outbox_events_tenant_id_fkey";

-- DropIndex
DROP INDEX "inventory_stocks_warehouse_id_product_id_key";

-- DropIndex
DROP INDEX "dispatch_decisions_fulfillment_order_id_key";

-- DropIndex
DROP INDEX "shipments_fulfillment_order_id_key";

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "current_contract_id" UUID,
ADD COLUMN     "intake_hold_reason" TEXT,
ADD COLUMN     "service_activated_at" TIMESTAMPTZ(6),
ADD COLUMN     "service_status" "SellerServiceStatus" NOT NULL DEFAULT 'PENDING_ACTIVATION',
ADD COLUMN     "service_version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "warehouses" ADD COLUMN     "cutoff_minute" INTEGER NOT NULL DEFAULT 840,
ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ADD COLUMN     "time_zone" TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
ALTER COLUMN "tenant_id" DROP NOT NULL,
ALTER COLUMN "district_code" DROP NOT NULL;

-- AlterTable
ALTER TABLE "warehouse_blackouts" ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ALTER COLUMN "tenant_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "declared_cost_vnd" DECIMAL(20,0),
ADD COLUMN     "min_inbound_shelf_life_pct" DECIMAL(5,2) NOT NULL DEFAULT 50,
ADD COLUMN     "min_outbound_days" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "shelf_life_days" INTEGER,
ADD COLUMN     "track_expiry" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "track_lot" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "inventory_stocks" ADD COLUMN     "bin_id" UUID,
ADD COLUMN     "lot_id" UUID,
ADD COLUMN     "position_kind" "StockPositionKind" NOT NULL DEFAULT 'LEGACY_UNMAPPED',
ADD COLUMN     "stock_state" "StockState" NOT NULL DEFAULT 'RECEIVING',
ADD COLUMN     "unit_volume_m3" DECIMAL(20,6),
ADD COLUMN     "unit_weight_g" INTEGER,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "inventory_reservations" ADD COLUMN     "assigned_at" TIMESTAMPTZ(6),
ADD COLUMN     "consumed_qty" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fulfillment_item_lot_id" UUID,
ADD COLUMN     "operation_key" TEXT,
ADD COLUMN     "stock_id" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "expires_at" DROP NOT NULL;

-- AlterTable
ALTER TABLE "inventory_transactions" ADD COLUMN     "actor_platform_user_id" UUID,
ADD COLUMN     "actor_scope" "ActorScope",
ADD COLUMN     "actor_user_id" UUID,
ADD COLUMN     "bin_id" UUID,
ADD COLUMN     "lot_id" UUID,
ADD COLUMN     "operation_key" TEXT,
ADD COLUMN     "stock_id" UUID,
ADD COLUMN     "system_reference" TEXT;

-- AlterTable
ALTER TABLE "routing_rules" ADD COLUMN     "exception_tenant_id" UUID,
ADD COLUMN     "kind" "RuleKind" NOT NULL DEFAULT 'ALLOCATION',
ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ADD COLUMN     "warehouse_id" UUID,
ALTER COLUMN "tenant_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "routing_rule_versions" ADD COLUMN     "created_by_platform_user_id" UUID,
ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ALTER COLUMN "tenant_id" DROP NOT NULL,
ALTER COLUMN "created_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "rule_simulation_logs" ADD COLUMN     "created_by_platform_user_id" UUID,
ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ALTER COLUMN "tenant_id" DROP NOT NULL,
ALTER COLUMN "created_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "fallback_chains" ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ALTER COLUMN "tenant_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "backorder_since" TIMESTAMPTZ(6),
ADD COLUMN     "hold_reason" TEXT,
ADD COLUMN     "kind" "OrderKind" NOT NULL DEFAULT 'SALES',
ADD COLUMN     "requested_lot_id" UUID,
ADD COLUMN     "requested_warehouse_id" UUID,
ADD COLUMN     "validated_at" TIMESTAMPTZ(6),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "to_district_code" DROP NOT NULL;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "declared_cost_snapshot_vnd" DECIMAL(20,0);

-- AlterTable
ALTER TABLE "fulfillment_orders" ADD COLUMN     "handed_over_at" TIMESTAMPTZ(6),
ADD COLUMN     "packed_at" TIMESTAMPTZ(6),
ADD COLUMN     "pick_assigned_at" TIMESTAMPTZ(6),
ADD COLUMN     "picked_at" TIMESTAMPTZ(6),
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "fulfillment_order_items" ADD COLUMN     "parent_order_item_id" UUID,
ADD COLUMN     "warehouse_id" UUID;

-- AlterTable
ALTER TABLE "order_status_history" ADD COLUMN     "actor_scope" "ActorScope",
ADD COLUMN     "changed_by_platform_user_id" UUID,
ADD COLUMN     "system_reference" TEXT;

-- AlterTable
ALTER TABLE "idempotency_keys" ADD COLUMN     "processing_state" "IdempotencyState" NOT NULL DEFAULT 'COMPLETED',
ADD COLUMN     "request_hash" TEXT,
ALTER COLUMN "response_status" DROP NOT NULL,
ALTER COLUMN "response_body" DROP NOT NULL;

-- AlterTable
ALTER TABLE "carrier_rate_cards" ADD COLUMN     "rounding_policy" JSONB,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "rate_quotes" ADD COLUMN     "calculation_snapshot" JSONB,
ADD COLUMN     "rate_card_id" UUID;

-- AlterTable
ALTER TABLE "dispatch_decisions" ADD COLUMN     "carrier_account_id" UUID,
ADD COLUMN     "decision_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "kind" "RuleKind" NOT NULL DEFAULT 'CARRIER',
ADD COLUMN     "snapshot" JSONB,
ADD COLUMN     "warehouse_id" UUID,
ALTER COLUMN "selected_carrier_id" DROP NOT NULL,
ALTER COLUMN "selected_service_id" DROP NOT NULL,
ALTER COLUMN "selected_credential_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "dispatch_attempts" ADD COLUMN     "booking_ref" TEXT,
ADD COLUMN     "booking_state" "BookingState" NOT NULL DEFAULT 'INTENT',
ADD COLUMN     "carrier_account_id" UUID,
ADD COLUMN     "lookup_evidence" JSONB,
ADD COLUMN     "request_hash" TEXT,
ADD COLUMN     "warehouse_id" UUID,
ALTER COLUMN "credential_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "shipments" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "booking_ref" TEXT,
ADD COLUMN     "booking_state" "BookingState" NOT NULL DEFAULT 'CONFIRMED',
ADD COLUMN     "carrier_account_id" UUID,
ADD COLUMN     "direction" "ShipmentDirection" NOT NULL DEFAULT 'OUTBOUND',
ADD COLUMN     "purchase_expected_fee_vnd" DECIMAL(20,0),
ADD COLUMN     "reconciled_cost_vnd" DECIMAL(20,0),
ADD COLUMN     "return_order_id" UUID,
ADD COLUMN     "seller_freight_snapshot_vnd" DECIMAL(20,0),
ADD COLUMN     "warehouse_id" UUID,
ALTER COLUMN "credential_id" DROP NOT NULL,
ALTER COLUMN "tracking_number" DROP NOT NULL;

-- AlterTable
ALTER TABLE "reconciliation_batches" ADD COLUMN     "carrier_account_id" UUID,
ADD COLUMN     "checkpoint_row" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "file_checksum" TEXT,
ADD COLUMN     "ownership_scope" "OwnershipScope" NOT NULL DEFAULT 'LEGACY_TENANT',
ADD COLUMN     "period_end" DATE,
ADD COLUMN     "period_start" DATE,
ADD COLUMN     "uploaded_by_platform_user_id" UUID,
ALTER COLUMN "tenant_id" DROP NOT NULL,
ALTER COLUMN "uploaded_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "reconciliation_records" ADD COLUMN     "remittance_basis" TEXT,
ADD COLUMN     "verified_at" TIMESTAMPTZ(6),
ADD COLUMN     "withheld_purchase_fee_vnd" DECIMAL(20,0),
ALTER COLUMN "tenant_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "reconciliation_match_overrides" ADD COLUMN     "matched_by_platform_user_id" UUID,
ALTER COLUMN "matched_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "dispute_tickets" ADD COLUMN     "created_by_platform_user_id" UUID,
ALTER COLUMN "created_by" DROP NOT NULL;

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "owner_scope" "ActorScope" NOT NULL DEFAULT 'TENANT',
ADD COLUMN     "schema_version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "warehouse_id" UUID,
ALTER COLUMN "tenant_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "seller_contracts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_kind" "ContractKind" NOT NULL,
    "agreement_version_ref" TEXT NOT NULL,
    "plan_version_id" UUID NOT NULL,
    "service_tariff_version_id" UUID NOT NULL,
    "freight_tariff_version_id" UUID NOT NULL,
    "status" "ContractStatus" NOT NULL,
    "accepted_by_user_id" UUID,
    "accepted_at" TIMESTAMPTZ(6),
    "confirmed_by_platform_user_id" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "signed_evidence_key" TEXT,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "deposit_required_vnd" DECIMAL(20,0) NOT NULL,
    "credit_limit_vnd" DECIMAL(20,0) NOT NULL,
    "claim_cap_vnd" DECIMAL(20,0) NOT NULL,
    "closure_requested_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "seller_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_plan_versions" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "monthly_fee_vnd" DECIMAL(20,0) NOT NULL,
    "sales_order_allowance" INTEGER NOT NULL,
    "storage_allowance_m3" DECIMAL(20,6) NOT NULL,
    "warehouse_allowance" INTEGER NOT NULL,
    "included_services" JSONB NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "effective_to" TIMESTAMPTZ(6),
    "published_by_platform_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "service_plan_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_tariff_versions" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "version_no" INTEGER NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "effective_to" TIMESTAMPTZ(6),
    "status" "TariffStatus" NOT NULL,
    "published_by_platform_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "service_tariff_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_tariff_lines" (
    "id" UUID NOT NULL,
    "tariff_version_id" UUID NOT NULL,
    "fee_type" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "lower_bound" DECIMAL(20,6) NOT NULL,
    "upper_bound" DECIMAL(20,6),
    "unit_price_vnd" DECIMAL(20,0) NOT NULL,
    "rounding_policy" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "service_tariff_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_freight_tariff_versions" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "version_no" INTEGER NOT NULL,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "effective_to" TIMESTAMPTZ(6),
    "status" "TariffStatus" NOT NULL,
    "reference_basis" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "seller_freight_tariff_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_freight_tariff_lines" (
    "id" UUID NOT NULL,
    "tariff_version_id" UUID NOT NULL,
    "direction" "ShipmentDirection" NOT NULL,
    "lane_code" TEXT NOT NULL,
    "min_weight_g" INTEGER NOT NULL,
    "max_weight_g" INTEGER,
    "base_price_vnd" DECIMAL(20,0) NOT NULL,
    "step_weight_g" INTEGER NOT NULL,
    "step_price_vnd" DECIMAL(20,0) NOT NULL,
    "rounding_policy" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "seller_freight_tariff_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_zones" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "zone_type" "WarehouseZoneType" NOT NULL,
    "is_active" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warehouse_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bin_locations" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "zone_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "barcode" TEXT NOT NULL,
    "max_weight_g" BIGINT NOT NULL,
    "max_volume_m3" DECIMAL(20,6) NOT NULL,
    "is_active" BOOLEAN NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bin_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bin_occupancies" (
    "bin_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claimed_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bin_occupancies_pkey" PRIMARY KEY ("bin_id")
);

-- CreateTable
CREATE TABLE "product_lots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "lot_code" TEXT NOT NULL,
    "manufactured_on" DATE,
    "expires_on" DATE,
    "first_received_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "LotStatus" NOT NULL,
    "recall_reason" TEXT,
    "recalled_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_shipments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "asn_code" TEXT NOT NULL,
    "external_reference" TEXT,
    "status" "InboundShipmentStatus" NOT NULL,
    "expected_arrival_at" TIMESTAMPTZ(6),
    "arrived_at" TIMESTAMPTZ(6),
    "submitted_at" TIMESTAMPTZ(6),
    "carton_label_refs" JSONB NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inbound_shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "inbound_shipment_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "declared_qty" INTEGER NOT NULL,
    "declared_lot_code" TEXT,
    "declared_expiry_on" DATE,
    "line_no" INTEGER NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inbound_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "receiving_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "inbound_line_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "received_qty" INTEGER NOT NULL,
    "accepted_qty" INTEGER NOT NULL,
    "quarantined_qty" INTEGER NOT NULL,
    "rejected_qty" INTEGER NOT NULL,
    "qc_state" "ReceivingQCState" NOT NULL,
    "approved_by_platform_user_id" UUID,
    "received_by_platform_user_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "operation_key" TEXT NOT NULL,
    "evidence_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "receiving_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qc_results" (
    "id" UUID NOT NULL,
    "receiving_record_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "inspection_version" INTEGER NOT NULL,
    "condition_code" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence_key" TEXT,
    "inspected_by_platform_user_id" UUID NOT NULL,
    "reviewed_by_platform_user_id" UUID,
    "status" "QCResultStatus" NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "qc_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "putaway_tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "task_kind" "PutawayTaskKind" NOT NULL,
    "source_ref_type" TEXT NOT NULL,
    "source_ref_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "from_bin_id" UUID,
    "to_bin_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "confirmed_qty" INTEGER NOT NULL,
    "status" "PutawayTaskStatus" NOT NULL,
    "assigned_to_platform_user_id" UUID,
    "operation_key" TEXT NOT NULL,
    "receiving_record_id" UUID,
    "pick_confirmation_id" UUID,
    "return_line_id" UUID,
    "source_stock_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "putaway_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_item_lots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_item_id" UUID NOT NULL,
    "stock_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "bin_id" UUID NOT NULL,
    "pick_wave_id" UUID,
    "allocated_qty" INTEGER NOT NULL,
    "picked_qty" INTEGER NOT NULL,
    "returned_qty" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "warehouse_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fulfillment_item_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pick_waves" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "wave_code" TEXT NOT NULL,
    "cutoff_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "PickWaveStatus" NOT NULL,
    "assigned_to_platform_user_id" UUID,
    "created_by_platform_user_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "pick_waves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pick_confirmations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_item_lot_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "picked_by_platform_user_id" UUID NOT NULL,
    "picked_at" TIMESTAMPTZ(6) NOT NULL,
    "operation_key" TEXT NOT NULL,
    "substitution_approval_ref" UUID,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pick_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "packing_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "content_verified_at" TIMESTAMPTZ(6),
    "actual_weight_g" INTEGER NOT NULL,
    "actual_length_cm" DECIMAL(10,2) NOT NULL,
    "actual_width_cm" DECIMAL(10,2) NOT NULL,
    "actual_height_cm" DECIMAL(10,2) NOT NULL,
    "packed_by_platform_user_id" UUID NOT NULL,
    "packed_at" TIMESTAMPTZ(6),
    "evidence_key" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "packing_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "packing_material_usages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "packing_record_id" UUID NOT NULL,
    "material_code" TEXT NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "operation_key" TEXT NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "packing_material_usages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manifests" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "carrier_account_id" UUID NOT NULL,
    "manifest_code" TEXT NOT NULL,
    "status" "ManifestStatus" NOT NULL,
    "parcel_count" INTEGER NOT NULL,
    "signed_at" TIMESTAMPTZ(6),
    "signed_by_platform_user_id" UUID,
    "carrier_ack_ref" TEXT,
    "evidence_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "manifests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manifest_shipments" (
    "manifest_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "confirmed_at" TIMESTAMPTZ(6),
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manifest_shipments_pkey" PRIMARY KEY ("manifest_id","shipment_id")
);

-- CreateTable
CREATE TABLE "carrier_accounts" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "environment" "DeploymentEnvironment" NOT NULL,
    "auth_type" "CarrierCredentialAuthType" NOT NULL,
    "encrypted_credentials" JSONB NOT NULL,
    "masked_preview" TEXT NOT NULL,
    "pickup_mapping" JSONB NOT NULL,
    "status" "CarrierAccountStatus" NOT NULL,
    "last_health_at" TIMESTAMPTZ(6),
    "key_version" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "carrier_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "origin_warehouse_id" UUID NOT NULL,
    "return_kind" "ReturnKind" NOT NULL,
    "status" "ReturnStatus" NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL,
    "authorized_by_platform_user_id" UUID,
    "arrived_at" TIMESTAMPTZ(6),
    "inspection_due_at" TIMESTAMPTZ(6),
    "external_return_ref" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "return_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "return_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "return_order_id" UUID NOT NULL,
    "fulfillment_item_lot_id" UUID NOT NULL,
    "requested_qty" INTEGER NOT NULL,
    "received_qty" INTEGER NOT NULL,
    "restocked_qty" INTEGER NOT NULL,
    "quarantined_qty" INTEGER NOT NULL,
    "disposed_qty" INTEGER NOT NULL,
    "classification" "ReturnClassification" NOT NULL,
    "inspected_by_platform_user_id" UUID,
    "inspected_at" TIMESTAMPTZ(6),
    "reviewed_by_platform_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "operation_key" TEXT NOT NULL,
    "evidence_key" TEXT,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "return_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_disposition_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "stock_id" UUID,
    "requested_qty" INTEGER NOT NULL,
    "action" "StockDispositionAction" NOT NULL,
    "consented_by_user_id" UUID,
    "consented_at" TIMESTAMPTZ(6),
    "policy_exception_code" TEXT,
    "approved_by_platform_user_id" UUID,
    "executed_qty" INTEGER NOT NULL,
    "evidence_key" TEXT,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stock_disposition_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cycle_counts" (
    "id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "status" "CycleCountStatus" NOT NULL,
    "snapshot_at" TIMESTAMPTZ(6) NOT NULL,
    "movement_cutoff_ref" TEXT NOT NULL,
    "assigned_to_platform_user_id" UUID NOT NULL,
    "approved_by_platform_user_id" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cycle_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cycle_count_lines" (
    "id" UUID NOT NULL,
    "cycle_count_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stock_id" UUID NOT NULL,
    "expected_qty" INTEGER NOT NULL,
    "observed_qty" INTEGER,
    "variance_qty" INTEGER,
    "evidence_key" TEXT,
    "review_status" "CountReviewStatus" NOT NULL,
    "adjustment_ref" UUID,
    "warehouse_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cycle_count_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claims" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "return_order_id" UUID,
    "responsibility" "ClaimResponsibility" NOT NULL,
    "status" "ClaimStatus" NOT NULL,
    "affected_qty" INTEGER NOT NULL,
    "declared_cost_snapshot_vnd" DECIMAL(20,0) NOT NULL,
    "contract_cap_snapshot_vnd" DECIMAL(20,0) NOT NULL,
    "approved_amount_vnd" DECIMAL(20,0),
    "investigated_by_platform_user_id" UUID,
    "approved_by_platform_user_id" UUID,
    "carrier_dispute_id" UUID,
    "evidence_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billable_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fee_type" TEXT NOT NULL,
    "ref_type" TEXT NOT NULL,
    "ref_id" UUID NOT NULL,
    "component_key" TEXT NOT NULL,
    "event_at" TIMESTAMPTZ(6) NOT NULL,
    "tariff_version_ref" UUID NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price_vnd" DECIMAL(20,0) NOT NULL,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "calculation_snapshot" JSONB NOT NULL,
    "service_tariff_version_id" UUID,
    "freight_tariff_version_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billable_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "invoice_no" TEXT NOT NULL,
    "document_type" "InvoiceDocumentType" NOT NULL,
    "period_key" TEXT NOT NULL,
    "status" "InvoiceStatus" NOT NULL,
    "issued_at" TIMESTAMPTZ(6),
    "due_on" DATE NOT NULL,
    "total_vnd" DECIMAL(20,0) NOT NULL,
    "pdf_object_key" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "billable_event_id" UUID,
    "description_snapshot" TEXT NOT NULL,
    "quantity" DECIMAL(20,6) NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price_vnd" DECIMAL(20,0) NOT NULL,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "obligation_purpose" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_ledger_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_kind" "LedgerAccountKind" NOT NULL,
    "entry_type" "LedgerEntryType" NOT NULL,
    "signed_amount_vnd" DECIMAL(20,0) NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "component_key" TEXT NOT NULL,
    "effective_at" TIMESTAMPTZ(6) NOT NULL,
    "posted_at" TIMESTAMPTZ(6) NOT NULL,
    "reverses_entry_id" UUID,
    "evidence_ref" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_obligations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID,
    "invoice_id" UUID,
    "purpose" "PaymentPurpose" NOT NULL,
    "period_key" TEXT NOT NULL,
    "amount_due_vnd" DECIMAL(20,0) NOT NULL,
    "due_on" DATE NOT NULL,
    "status" "PaymentObligationStatus" NOT NULL,
    "source_reference" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_obligations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" "DeploymentEnvironment" NOT NULL,
    "merchant_ref" TEXT NOT NULL,
    "internal_reference" TEXT NOT NULL,
    "provider_order_id" TEXT,
    "provider_transaction_id" TEXT,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL,
    "verified_at" TIMESTAMPTZ(6),
    "verified_by_platform_user_id" UUID,
    "bank_reference" TEXT,
    "evidence_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_transaction_id" UUID NOT NULL,
    "payment_obligation_id" UUID NOT NULL,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "allocation_reference" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_notifications" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" "DeploymentEnvironment" NOT NULL,
    "merchant_ref" TEXT NOT NULL,
    "external_notification_ref" TEXT NOT NULL,
    "payment_transaction_id" UUID,
    "authenticated" BOOLEAN NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "masked_payload" JSONB NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "processing_state" "PaymentNotificationState" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_statements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" "PayoutStatementStatus" NOT NULL,
    "review_deadline_at" TIMESTAMPTZ(6) NOT NULL,
    "eligible_amount_vnd" DECIMAL(20,0) NOT NULL,
    "confirmed_by_user_id" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "approved_by_platform_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payout_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "statement_id" UUID NOT NULL,
    "ledger_entry_id" UUID NOT NULL,
    "included_amount_vnd" DECIMAL(20,0) NOT NULL,
    "line_status" "PayoutLineStatus" NOT NULL,
    "carry_forward_from_line_id" UUID,
    "allocation_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payout_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_disputes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payout_line_id" UUID NOT NULL,
    "disputed_amount_vnd" DECIMAL(20,0) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "PayoutDisputeStatus" NOT NULL,
    "resolved_by_platform_user_id" UUID,
    "adjustment_entry_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payout_disputes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payout_transfers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "statement_id" UUID,
    "transfer_kind" "PayoutTransferKind" NOT NULL,
    "bank_source_namespace" TEXT NOT NULL,
    "bank_reference" TEXT NOT NULL,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "status" "PayoutTransferStatus" NOT NULL,
    "confirmed_by_platform_user_id" UUID,
    "confirmed_at" TIMESTAMPTZ(6),
    "evidence_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payout_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_daily_snapshots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "business_date" DATE NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "accountable_qty" INTEGER NOT NULL,
    "sku_volume_m3" DECIMAL(20,6) NOT NULL,
    "accountable_volume_m3" DECIMAL(20,6) NOT NULL,
    "cutoff_at" TIMESTAMPTZ(6) NOT NULL,
    "source_basis" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_daily_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_postings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "reconciliation_record_id" UUID NOT NULL,
    "effect_kind" TEXT NOT NULL,
    "effect_version" INTEGER NOT NULL,
    "amount_vnd" DECIMAL(20,0) NOT NULL,
    "remittance_basis" "RemittanceBasis" NOT NULL,
    "withheld_freight_vnd" DECIMAL(20,0) NOT NULL,
    "reverses_posting_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reconciliation_postings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "operational_exceptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "warehouse_id" UUID,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "reason_code" TEXT NOT NULL,
    "status" "OperationalExceptionStatus" NOT NULL,
    "assigned_to_platform_user_id" UUID,
    "resolution_ref" TEXT,
    "correlation_id" TEXT NOT NULL,
    "evidence_refs" JSONB NOT NULL,
    "order_id" UUID,
    "dispatch_attempt_id" UUID,
    "return_order_id" UUID,
    "stock_disposition_request_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "operational_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_suggestions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "warehouse_id" UUID,
    "source_ref_type" TEXT NOT NULL,
    "source_ref_id" UUID NOT NULL,
    "model_version" TEXT NOT NULL,
    "confidence" DECIMAL(20,6) NOT NULL,
    "status" "AISuggestionStatus" NOT NULL,
    "proposal" JSONB NOT NULL,
    "reviewed_by_owner_ref" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "applied_business_operation_ref" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "ai_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forecasts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "window_start" DATE NOT NULL,
    "window_end" DATE NOT NULL,
    "horizon_days" INTEGER NOT NULL,
    "model_version" TEXT NOT NULL,
    "sample_size" INTEGER NOT NULL,
    "forecast_values" JSONB NOT NULL,
    "evaluation_basis" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "forecasts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "seller_contracts_tenant_id_created_at_idx" ON "seller_contracts"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "seller_contracts_tenant_id_id_key" ON "seller_contracts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "service_plan_versions_plan_id_version_no_key" ON "service_plan_versions"("plan_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "service_tariff_versions_code_version_no_key" ON "service_tariff_versions"("code", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "service_tariff_lines_tariff_version_id_fee_type_unit_lower__key" ON "service_tariff_lines"("tariff_version_id", "fee_type", "unit", "lower_bound");

-- CreateIndex
CREATE UNIQUE INDEX "seller_freight_tariff_versions_code_version_no_key" ON "seller_freight_tariff_versions"("code", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "seller_freight_tariff_lines_tariff_version_id_direction_lan_key" ON "seller_freight_tariff_lines"("tariff_version_id", "direction", "lane_code", "min_weight_g");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_zones_id_warehouse_id_key" ON "warehouse_zones"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_zones_warehouse_id_code_key" ON "warehouse_zones"("warehouse_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "bin_locations_id_warehouse_id_key" ON "bin_locations"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "bin_locations_warehouse_id_code_key" ON "bin_locations"("warehouse_id", "code");

-- CreateIndex
CREATE INDEX "bin_occupancies_tenant_id_created_at_idx" ON "bin_occupancies"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "product_lots_tenant_id_created_at_idx" ON "product_lots"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "product_lots_tenant_id_id_product_id_key" ON "product_lots"("tenant_id", "id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_lots_tenant_id_id_key" ON "product_lots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "product_lots_tenant_id_product_id_lot_code_key" ON "product_lots"("tenant_id", "product_id", "lot_code");

-- CreateIndex
CREATE INDEX "inbound_shipments_tenant_id_created_at_idx" ON "inbound_shipments"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_shipments_id_warehouse_id_key" ON "inbound_shipments"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_shipments_tenant_id_id_warehouse_id_key" ON "inbound_shipments"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_shipments_tenant_id_id_key" ON "inbound_shipments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_shipments_tenant_id_asn_code_key" ON "inbound_shipments"("tenant_id", "asn_code");

-- CreateIndex
CREATE INDEX "inbound_lines_tenant_id_created_at_idx" ON "inbound_lines"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_lines_id_warehouse_id_key" ON "inbound_lines"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_lines_tenant_id_id_warehouse_id_key" ON "inbound_lines"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_lines_tenant_id_id_key" ON "inbound_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_lines_inbound_shipment_id_line_no_key" ON "inbound_lines"("inbound_shipment_id", "line_no");

-- CreateIndex
CREATE INDEX "receiving_records_tenant_id_created_at_idx" ON "receiving_records"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "receiving_records_id_warehouse_id_key" ON "receiving_records"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "receiving_records_tenant_id_id_warehouse_id_key" ON "receiving_records"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "receiving_records_tenant_id_id_key" ON "receiving_records"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "receiving_records_tenant_id_operation_key_key" ON "receiving_records"("tenant_id", "operation_key");

-- CreateIndex
CREATE INDEX "qc_results_tenant_id_created_at_idx" ON "qc_results"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "qc_results_id_warehouse_id_key" ON "qc_results"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "qc_results_tenant_id_id_warehouse_id_key" ON "qc_results"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "qc_results_tenant_id_id_key" ON "qc_results"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "qc_results_receiving_record_id_inspection_version_condition_key" ON "qc_results"("receiving_record_id", "inspection_version", "condition_code");

-- CreateIndex
CREATE INDEX "putaway_tasks_tenant_id_created_at_idx" ON "putaway_tasks"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "putaway_tasks_id_warehouse_id_key" ON "putaway_tasks"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "putaway_tasks_tenant_id_id_warehouse_id_key" ON "putaway_tasks"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "putaway_tasks_tenant_id_id_key" ON "putaway_tasks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "putaway_tasks_tenant_id_operation_key_key" ON "putaway_tasks"("tenant_id", "operation_key");

-- CreateIndex
CREATE INDEX "fulfillment_item_lots_tenant_id_created_at_idx" ON "fulfillment_item_lots"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_item_lots_id_warehouse_id_key" ON "fulfillment_item_lots"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_item_lots_tenant_id_id_warehouse_id_key" ON "fulfillment_item_lots"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_item_lots_tenant_id_id_key" ON "fulfillment_item_lots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "pick_waves_id_warehouse_id_key" ON "pick_waves"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "pick_waves_warehouse_id_wave_code_key" ON "pick_waves"("warehouse_id", "wave_code");

-- CreateIndex
CREATE INDEX "pick_confirmations_tenant_id_created_at_idx" ON "pick_confirmations"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "pick_confirmations_id_warehouse_id_key" ON "pick_confirmations"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "pick_confirmations_tenant_id_id_warehouse_id_key" ON "pick_confirmations"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "pick_confirmations_tenant_id_id_key" ON "pick_confirmations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "pick_confirmations_tenant_id_operation_key_key" ON "pick_confirmations"("tenant_id", "operation_key");

-- CreateIndex
CREATE INDEX "packing_records_tenant_id_created_at_idx" ON "packing_records"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "packing_records_id_warehouse_id_key" ON "packing_records"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "packing_records_tenant_id_id_warehouse_id_key" ON "packing_records"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "packing_records_tenant_id_id_key" ON "packing_records"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "packing_records_fulfillment_order_id_key" ON "packing_records"("fulfillment_order_id");

-- CreateIndex
CREATE INDEX "packing_material_usages_tenant_id_created_at_idx" ON "packing_material_usages"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "packing_material_usages_id_warehouse_id_key" ON "packing_material_usages"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "packing_material_usages_tenant_id_id_warehouse_id_key" ON "packing_material_usages"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "packing_material_usages_tenant_id_id_key" ON "packing_material_usages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "packing_material_usages_tenant_id_operation_key_key" ON "packing_material_usages"("tenant_id", "operation_key");

-- CreateIndex
CREATE UNIQUE INDEX "manifests_id_warehouse_id_key" ON "manifests"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "manifests_warehouse_id_manifest_code_key" ON "manifests"("warehouse_id", "manifest_code");

-- CreateIndex
CREATE INDEX "manifest_shipments_tenant_id_created_at_idx" ON "manifest_shipments"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "manifest_shipments_shipment_id_key" ON "manifest_shipments"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_accounts_id_warehouse_id_key" ON "carrier_accounts"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_accounts_id_warehouse_id_carrier_id_key" ON "carrier_accounts"("id", "warehouse_id", "carrier_id");

-- CreateIndex
CREATE INDEX "return_orders_tenant_id_created_at_idx" ON "return_orders"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "return_orders_tenant_id_id_origin_warehouse_id_key" ON "return_orders"("tenant_id", "id", "origin_warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "return_orders_tenant_id_id_key" ON "return_orders"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "return_lines_tenant_id_created_at_idx" ON "return_lines"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "return_lines_id_warehouse_id_key" ON "return_lines"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "return_lines_tenant_id_id_warehouse_id_key" ON "return_lines"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "return_lines_tenant_id_id_key" ON "return_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "return_lines_tenant_id_operation_key_key" ON "return_lines"("tenant_id", "operation_key");

-- CreateIndex
CREATE INDEX "stock_disposition_requests_tenant_id_created_at_idx" ON "stock_disposition_requests"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "stock_disposition_requests_id_warehouse_id_key" ON "stock_disposition_requests"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_disposition_requests_tenant_id_id_warehouse_id_key" ON "stock_disposition_requests"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_disposition_requests_tenant_id_id_key" ON "stock_disposition_requests"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cycle_counts_id_warehouse_id_key" ON "cycle_counts"("id", "warehouse_id");

-- CreateIndex
CREATE INDEX "cycle_count_lines_tenant_id_created_at_idx" ON "cycle_count_lines"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cycle_count_lines_id_warehouse_id_key" ON "cycle_count_lines"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "cycle_count_lines_tenant_id_id_warehouse_id_key" ON "cycle_count_lines"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "cycle_count_lines_tenant_id_id_key" ON "cycle_count_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cycle_count_lines_cycle_count_id_stock_id_key" ON "cycle_count_lines"("cycle_count_id", "stock_id");

-- CreateIndex
CREATE INDEX "claims_tenant_id_created_at_idx" ON "claims"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "claims_tenant_id_id_key" ON "claims"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "billable_events_tenant_id_created_at_idx" ON "billable_events"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "billable_events_tenant_id_id_key" ON "billable_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "billable_events_tenant_id_fee_type_ref_type_ref_id_componen_key" ON "billable_events"("tenant_id", "fee_type", "ref_type", "ref_id", "component_key");

-- CreateIndex
CREATE INDEX "invoices_tenant_id_created_at_idx" ON "invoices"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_tenant_id_id_key" ON "invoices"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_contract_id_document_type_period_key_key" ON "invoices"("contract_id", "document_type", "period_key");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_invoice_no_key" ON "invoices"("invoice_no");

-- CreateIndex
CREATE INDEX "invoice_lines_tenant_id_created_at_idx" ON "invoice_lines"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_lines_tenant_id_id_key" ON "invoice_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_lines_billable_event_id_key" ON "invoice_lines"("billable_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_lines_invoice_id_line_no_key" ON "invoice_lines"("invoice_id", "line_no");

-- CreateIndex
CREATE INDEX "seller_ledger_entries_tenant_id_created_at_idx" ON "seller_ledger_entries"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "seller_ledger_entries_tenant_id_id_key" ON "seller_ledger_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "seller_ledger_entries_tenant_id_account_kind_source_type_so_key" ON "seller_ledger_entries"("tenant_id", "account_kind", "source_type", "source_id", "component_key");

-- CreateIndex
CREATE INDEX "payment_obligations_tenant_id_created_at_idx" ON "payment_obligations"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_obligations_tenant_id_id_key" ON "payment_obligations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_obligations_tenant_id_source_reference_key" ON "payment_obligations"("tenant_id", "source_reference");

-- CreateIndex
CREATE INDEX "payment_transactions_tenant_id_created_at_idx" ON "payment_transactions"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_tenant_id_id_key" ON "payment_transactions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_provider_environment_merchant_ref_bank_key" ON "payment_transactions"("provider", "environment", "merchant_ref", "bank_reference");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_provider_environment_merchant_ref_prov_key" ON "payment_transactions"("provider", "environment", "merchant_ref", "provider_transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_provider_environment_merchant_ref_inte_key" ON "payment_transactions"("provider", "environment", "merchant_ref", "internal_reference");

-- CreateIndex
CREATE INDEX "payment_allocations_tenant_id_created_at_idx" ON "payment_allocations"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_tenant_id_id_key" ON "payment_allocations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_tenant_id_allocation_reference_key" ON "payment_allocations"("tenant_id", "allocation_reference");

-- CreateIndex
CREATE UNIQUE INDEX "payment_notifications_provider_environment_merchant_ref_ext_key" ON "payment_notifications"("provider", "environment", "merchant_ref", "external_notification_ref");

-- CreateIndex
CREATE INDEX "payout_statements_tenant_id_created_at_idx" ON "payout_statements"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payout_statements_tenant_id_id_key" ON "payout_statements"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payout_statements_tenant_id_period_start_period_end_revisio_key" ON "payout_statements"("tenant_id", "period_start", "period_end", "revision");

-- CreateIndex
CREATE INDEX "payout_lines_tenant_id_created_at_idx" ON "payout_lines"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payout_lines_tenant_id_id_key" ON "payout_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payout_lines_tenant_id_allocation_key_key" ON "payout_lines"("tenant_id", "allocation_key");

-- CreateIndex
CREATE INDEX "payout_disputes_tenant_id_created_at_idx" ON "payout_disputes"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payout_disputes_tenant_id_id_key" ON "payout_disputes"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "payout_transfers_tenant_id_created_at_idx" ON "payout_transfers"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payout_transfers_tenant_id_id_key" ON "payout_transfers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payout_transfers_bank_source_namespace_bank_reference_key" ON "payout_transfers"("bank_source_namespace", "bank_reference");

-- CreateIndex
CREATE INDEX "inventory_daily_snapshots_tenant_id_created_at_idx" ON "inventory_daily_snapshots"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_daily_snapshots_id_warehouse_id_key" ON "inventory_daily_snapshots"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_daily_snapshots_tenant_id_id_warehouse_id_key" ON "inventory_daily_snapshots"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_daily_snapshots_tenant_id_id_key" ON "inventory_daily_snapshots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_daily_snapshots_tenant_id_business_date_warehouse_key" ON "inventory_daily_snapshots"("tenant_id", "business_date", "warehouse_id", "product_id");

-- CreateIndex
CREATE INDEX "reconciliation_postings_tenant_id_created_at_idx" ON "reconciliation_postings"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_postings_tenant_id_id_key" ON "reconciliation_postings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_postings_shipment_id_effect_kind_effect_vers_key" ON "reconciliation_postings"("shipment_id", "effect_kind", "effect_version");

-- CreateIndex
CREATE INDEX "operational_exceptions_tenant_id_created_at_idx" ON "operational_exceptions"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "operational_exceptions_id_warehouse_id_key" ON "operational_exceptions"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "operational_exceptions_tenant_id_id_warehouse_id_key" ON "operational_exceptions"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "operational_exceptions_tenant_id_id_key" ON "operational_exceptions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "ai_suggestions_tenant_id_created_at_idx" ON "ai_suggestions"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_suggestions_id_warehouse_id_key" ON "ai_suggestions"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_suggestions_tenant_id_id_warehouse_id_key" ON "ai_suggestions"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_suggestions_tenant_id_id_key" ON "ai_suggestions"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "forecasts_tenant_id_created_at_idx" ON "forecasts"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "forecasts_id_warehouse_id_key" ON "forecasts"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "forecasts_tenant_id_id_warehouse_id_key" ON "forecasts"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "forecasts_tenant_id_id_key" ON "forecasts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_subscriptions_tenant_id_id_key" ON "tenant_subscriptions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_usage_counters_tenant_id_id_key" ON "tenant_usage_counters"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenant_id_id_key" ON "users"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "platform_user_warehouses_id_warehouse_id_key" ON "platform_user_warehouses"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_tokens_tenant_id_id_key" ON "user_tokens"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_tenant_id_id_key" ON "refresh_tokens"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_settings_tenant_id_id_key" ON "tenant_settings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_endpoints_tenant_id_id_key" ON "webhook_endpoints"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_tenant_id_id_key" ON "webhook_deliveries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_api_keys_tenant_id_id_key" ON "tenant_api_keys"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_connections_tenant_id_id_key" ON "integration_connections"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_tenant_id_id_key" ON "warehouses"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_blackouts_id_warehouse_id_key" ON "warehouse_blackouts"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_blackouts_tenant_id_id_warehouse_id_key" ON "warehouse_blackouts"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouse_blackouts_tenant_id_id_key" ON "warehouse_blackouts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "products_tenant_id_id_key" ON "products"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_blackout_zones_tenant_id_id_key" ON "carrier_blackout_zones"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_carrier_credentials_tenant_id_id_key" ON "tenant_carrier_credentials"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stocks_tenant_id_id_product_id_warehouse_id_lot_i_key" ON "inventory_stocks"("tenant_id", "id", "product_id", "warehouse_id", "lot_id", "bin_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stocks_id_warehouse_id_key" ON "inventory_stocks"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stocks_tenant_id_id_warehouse_id_key" ON "inventory_stocks"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stocks_tenant_id_id_key" ON "inventory_stocks"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stocks_tenant_id_product_id_lot_id_bin_id_key" ON "inventory_stocks"("tenant_id", "product_id", "lot_id", "bin_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_reservations_id_warehouse_id_key" ON "inventory_reservations"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_reservations_tenant_id_id_warehouse_id_key" ON "inventory_reservations"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_reservations_tenant_id_id_key" ON "inventory_reservations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_transactions_id_warehouse_id_key" ON "inventory_transactions"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_transactions_tenant_id_id_warehouse_id_key" ON "inventory_transactions"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_transactions_tenant_id_id_key" ON "inventory_transactions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "routing_rules_id_warehouse_id_key" ON "routing_rules"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "routing_rules_tenant_id_id_warehouse_id_key" ON "routing_rules"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "routing_rules_tenant_id_id_key" ON "routing_rules"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "routing_rule_versions_tenant_id_id_key" ON "routing_rule_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rule_simulation_logs_tenant_id_id_key" ON "rule_simulation_logs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fallback_chains_tenant_id_id_key" ON "fallback_chains"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_tenant_id_id_key" ON "orders"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_tenant_id_id_key" ON "order_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_id_warehouse_id_key" ON "fulfillment_orders"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_tenant_id_id_warehouse_id_key" ON "fulfillment_orders"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_tenant_id_id_key" ON "fulfillment_orders"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_items_id_warehouse_id_key" ON "fulfillment_order_items"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_items_tenant_id_id_warehouse_id_key" ON "fulfillment_order_items"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_items_tenant_id_id_key" ON "fulfillment_order_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_items_tenant_id_id_warehouse_id_product_i_key" ON "fulfillment_order_items"("tenant_id", "id", "warehouse_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_status_history_tenant_id_id_key" ON "order_status_history"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_id_key" ON "idempotency_keys"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_rate_cards_tenant_id_id_key" ON "carrier_rate_cards"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_quotes_tenant_id_id_key" ON "rate_quotes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_decisions_id_warehouse_id_key" ON "dispatch_decisions"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_decisions_tenant_id_id_warehouse_id_key" ON "dispatch_decisions"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_decisions_tenant_id_id_key" ON "dispatch_decisions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_decisions_fulfillment_order_id_kind_decision_versi_key" ON "dispatch_decisions"("fulfillment_order_id", "kind", "decision_version");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_attempts_id_warehouse_id_key" ON "dispatch_attempts"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_attempts_tenant_id_id_warehouse_id_key" ON "dispatch_attempts"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_attempts_tenant_id_id_key" ON "dispatch_attempts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_id_warehouse_id_key" ON "shipments"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tenant_id_id_warehouse_id_key" ON "shipments"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tenant_id_id_key" ON "shipments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_events_tenant_id_id_key" ON "tracking_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_batches_tenant_id_id_key" ON "reconciliation_batches"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_records_tenant_id_id_key" ON "reconciliation_records"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_match_overrides_tenant_id_id_key" ON "reconciliation_match_overrides"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_match_overrides_tenant_id_record_id_key" ON "reconciliation_match_overrides"("tenant_id", "record_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispute_tickets_tenant_id_id_key" ON "dispute_tickets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_failures_tenant_id_id_key" ON "integration_failures"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "job_executions_tenant_id_id_key" ON "job_executions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_tenant_id_id_key" ON "notification_templates"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_logs_tenant_id_id_key" ON "notification_logs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_id_warehouse_id_key" ON "outbox_events"("id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_tenant_id_id_warehouse_id_key" ON "outbox_events"("tenant_id", "id", "warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_tenant_id_id_key" ON "outbox_events"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_id_current_contract_id_fkey" FOREIGN KEY ("id", "current_contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "user_tokens" ADD CONSTRAINT "user_tokens_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_permissions" ADD CONSTRAINT "user_permissions_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_tenant_id_user_id_fkey" FOREIGN KEY ("tenant_id", "user_id") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_endpoint_id_fkey" FOREIGN KEY ("tenant_id", "endpoint_id") REFERENCES "webhook_endpoints"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_event_id_fkey" FOREIGN KEY ("tenant_id", "event_id") REFERENCES "outbox_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_blackouts" ADD CONSTRAINT "warehouse_blackouts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_carrier_credentials" ADD CONSTRAINT "warehouse_carrier_credentials_tenant_id_credential_id_fkey" FOREIGN KEY ("tenant_id", "credential_id") REFERENCES "tenant_carrier_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stocks" ADD CONSTRAINT "inventory_stocks_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stocks" ADD CONSTRAINT "inventory_stocks_bin_id_warehouse_id_fkey" FOREIGN KEY ("bin_id", "warehouse_id") REFERENCES "bin_locations"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_stocks" ADD CONSTRAINT "inventory_stocks_tenant_id_lot_id_product_id_fkey" FOREIGN KEY ("tenant_id", "lot_id", "product_id") REFERENCES "product_lots"("tenant_id", "id", "product_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_tenant_id_stock_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "stock_id", "warehouse_id") REFERENCES "inventory_stocks"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_tenant_id_fulfillment_item_lot_id_w_fkey" FOREIGN KEY ("tenant_id", "fulfillment_item_lot_id", "warehouse_id") REFERENCES "fulfillment_item_lots"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_bin_id_warehouse_id_fkey" FOREIGN KEY ("bin_id", "warehouse_id") REFERENCES "bin_locations"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_tenant_id_lot_id_product_id_fkey" FOREIGN KEY ("tenant_id", "lot_id", "product_id") REFERENCES "product_lots"("tenant_id", "id", "product_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_tenant_id_stock_id_product_id_wareh_fkey" FOREIGN KEY ("tenant_id", "stock_id", "product_id", "warehouse_id", "lot_id", "bin_id") REFERENCES "inventory_stocks"("tenant_id", "id", "product_id", "warehouse_id", "lot_id", "bin_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_tenant_id_actor_user_id_fkey" FOREIGN KEY ("tenant_id", "actor_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_actor_platform_user_id_fkey" FOREIGN KEY ("actor_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routing_rules" ADD CONSTRAINT "routing_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rules" ADD CONSTRAINT "routing_rules_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routing_rules" ADD CONSTRAINT "routing_rules_exception_tenant_id_fkey" FOREIGN KEY ("exception_tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "routing_rule_versions" ADD CONSTRAINT "routing_rule_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rule_versions" ADD CONSTRAINT "routing_rule_versions_tenant_id_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rule_versions" ADD CONSTRAINT "routing_rule_versions_created_by_platform_user_id_fkey" FOREIGN KEY ("created_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rule_simulation_logs" ADD CONSTRAINT "rule_simulation_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_simulation_logs" ADD CONSTRAINT "rule_simulation_logs_tenant_id_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_simulation_logs" ADD CONSTRAINT "rule_simulation_logs_created_by_platform_user_id_fkey" FOREIGN KEY ("created_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fallback_chains" ADD CONSTRAINT "fallback_chains_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_requested_warehouse_id_fkey" FOREIGN KEY ("requested_warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_requested_lot_id_fkey" FOREIGN KEY ("tenant_id", "requested_lot_id") REFERENCES "product_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_orders" ADD CONSTRAINT "fulfillment_orders_tenant_id_parent_order_id_fkey" FOREIGN KEY ("tenant_id", "parent_order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_tenant_id_parent_order_item_id_fkey" FOREIGN KEY ("tenant_id", "parent_order_item_id") REFERENCES "order_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_tenant_id_changed_by_fkey" FOREIGN KEY ("tenant_id", "changed_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_changed_by_platform_user_id_fkey" FOREIGN KEY ("changed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_quotes" ADD CONSTRAINT "rate_quotes_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_quotes" ADD CONSTRAINT "rate_quotes_rate_card_id_fkey" FOREIGN KEY ("rate_card_id") REFERENCES "carrier_rate_cards"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_selected_carrier_id_fkey" FOREIGN KEY ("selected_carrier_id") REFERENCES "carriers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_selected_service_id_fkey" FOREIGN KEY ("selected_service_id") REFERENCES "carrier_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_tenant_id_selected_credential_id_fkey" FOREIGN KEY ("tenant_id", "selected_credential_id") REFERENCES "tenant_carrier_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_carrier_account_id_warehouse_id_fkey" FOREIGN KEY ("carrier_account_id", "warehouse_id") REFERENCES "carrier_accounts"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_tenant_id_credential_id_fkey" FOREIGN KEY ("tenant_id", "credential_id") REFERENCES "tenant_carrier_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_carrier_account_id_warehouse_id_fkey" FOREIGN KEY ("carrier_account_id", "warehouse_id") REFERENCES "carrier_accounts"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_credential_id_fkey" FOREIGN KEY ("tenant_id", "credential_id") REFERENCES "tenant_carrier_credentials"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_carrier_account_id_warehouse_id_carrier_id_fkey" FOREIGN KEY ("carrier_account_id", "warehouse_id", "carrier_id") REFERENCES "carrier_accounts"("id", "warehouse_id", "carrier_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_return_order_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "return_order_id", "warehouse_id") REFERENCES "return_orders"("tenant_id", "id", "origin_warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_tenant_id_uploaded_by_fkey" FOREIGN KEY ("tenant_id", "uploaded_by") REFERENCES "users"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_carrier_account_id_fkey" FOREIGN KEY ("carrier_account_id") REFERENCES "carrier_accounts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_uploaded_by_platform_user_id_fkey" FOREIGN KEY ("uploaded_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "reconciliation_records" ADD CONSTRAINT "reconciliation_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_records" ADD CONSTRAINT "reconciliation_records_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_tenant_id_record_id_fkey" FOREIGN KEY ("tenant_id", "record_id") REFERENCES "reconciliation_records"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_tenant_id_matched_by_fkey" FOREIGN KEY ("tenant_id", "matched_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_matched_by_platform_user_id_fkey" FOREIGN KEY ("matched_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dispute_tickets" ADD CONSTRAINT "dispute_tickets_tenant_id_created_by_fkey" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_tickets" ADD CONSTRAINT "dispute_tickets_created_by_platform_user_id_fkey" FOREIGN KEY ("created_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dispute_ticket_items" ADD CONSTRAINT "dispute_ticket_items_tenant_id_ticket_id_fkey" FOREIGN KEY ("tenant_id", "ticket_id") REFERENCES "dispute_tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_ticket_items" ADD CONSTRAINT "dispute_ticket_items_tenant_id_record_id_fkey" FOREIGN KEY ("tenant_id", "record_id") REFERENCES "reconciliation_records"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_failures" ADD CONSTRAINT "integration_failures_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_plan_version_id_fkey" FOREIGN KEY ("plan_version_id") REFERENCES "service_plan_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_service_tariff_version_id_fkey" FOREIGN KEY ("service_tariff_version_id") REFERENCES "service_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_freight_tariff_version_id_fkey" FOREIGN KEY ("freight_tariff_version_id") REFERENCES "seller_freight_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_tenant_id_accepted_by_user_id_fkey" FOREIGN KEY ("tenant_id", "accepted_by_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_contracts" ADD CONSTRAINT "seller_contracts_confirmed_by_platform_user_id_fkey" FOREIGN KEY ("confirmed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_plan_versions" ADD CONSTRAINT "service_plan_versions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_plan_versions" ADD CONSTRAINT "service_plan_versions_published_by_platform_user_id_fkey" FOREIGN KEY ("published_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_tariff_versions" ADD CONSTRAINT "service_tariff_versions_published_by_platform_user_id_fkey" FOREIGN KEY ("published_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "service_tariff_lines" ADD CONSTRAINT "service_tariff_lines_tariff_version_id_fkey" FOREIGN KEY ("tariff_version_id") REFERENCES "service_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_freight_tariff_lines" ADD CONSTRAINT "seller_freight_tariff_lines_tariff_version_id_fkey" FOREIGN KEY ("tariff_version_id") REFERENCES "seller_freight_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "warehouse_zones" ADD CONSTRAINT "warehouse_zones_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bin_locations" ADD CONSTRAINT "bin_locations_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bin_locations" ADD CONSTRAINT "bin_locations_zone_id_warehouse_id_fkey" FOREIGN KEY ("zone_id", "warehouse_id") REFERENCES "warehouse_zones"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bin_occupancies" ADD CONSTRAINT "bin_occupancies_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bin_occupancies" ADD CONSTRAINT "bin_occupancies_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bin_occupancies" ADD CONSTRAINT "bin_occupancies_bin_id_warehouse_id_fkey" FOREIGN KEY ("bin_id", "warehouse_id") REFERENCES "bin_locations"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "product_lots" ADD CONSTRAINT "product_lots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "product_lots" ADD CONSTRAINT "product_lots_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_shipments" ADD CONSTRAINT "inbound_shipments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_shipments" ADD CONSTRAINT "inbound_shipments_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_shipments" ADD CONSTRAINT "inbound_shipments_tenant_id_created_by_user_id_fkey" FOREIGN KEY ("tenant_id", "created_by_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_lines" ADD CONSTRAINT "inbound_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_lines" ADD CONSTRAINT "inbound_lines_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_lines" ADD CONSTRAINT "inbound_lines_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inbound_lines" ADD CONSTRAINT "inbound_lines_tenant_id_inbound_shipment_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "inbound_shipment_id", "warehouse_id") REFERENCES "inbound_shipments"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "product_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_tenant_id_inbound_line_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "inbound_line_id", "warehouse_id") REFERENCES "inbound_lines"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_approved_by_platform_user_id_fkey" FOREIGN KEY ("approved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "receiving_records" ADD CONSTRAINT "receiving_records_received_by_platform_user_id_fkey" FOREIGN KEY ("received_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "qc_results" ADD CONSTRAINT "qc_results_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "qc_results" ADD CONSTRAINT "qc_results_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "qc_results" ADD CONSTRAINT "qc_results_tenant_id_receiving_record_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "receiving_record_id", "warehouse_id") REFERENCES "receiving_records"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "qc_results" ADD CONSTRAINT "qc_results_inspected_by_platform_user_id_fkey" FOREIGN KEY ("inspected_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "qc_results" ADD CONSTRAINT "qc_results_reviewed_by_platform_user_id_fkey" FOREIGN KEY ("reviewed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_from_bin_id_warehouse_id_fkey" FOREIGN KEY ("from_bin_id", "warehouse_id") REFERENCES "bin_locations"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_to_bin_id_warehouse_id_fkey" FOREIGN KEY ("to_bin_id", "warehouse_id") REFERENCES "bin_locations"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "product_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_tenant_id_source_stock_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "source_stock_id", "warehouse_id") REFERENCES "inventory_stocks"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_tenant_id_receiving_record_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "receiving_record_id", "warehouse_id") REFERENCES "receiving_records"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_tenant_id_pick_confirmation_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "pick_confirmation_id", "warehouse_id") REFERENCES "pick_confirmations"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_tenant_id_return_line_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "return_line_id", "warehouse_id") REFERENCES "return_lines"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "putaway_tasks" ADD CONSTRAINT "putaway_tasks_assigned_to_platform_user_id_fkey" FOREIGN KEY ("assigned_to_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_bin_id_warehouse_id_fkey" FOREIGN KEY ("bin_id", "warehouse_id") REFERENCES "bin_locations"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_tenant_id_lot_id_product_id_fkey" FOREIGN KEY ("tenant_id", "lot_id", "product_id") REFERENCES "product_lots"("tenant_id", "id", "product_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_tenant_id_stock_id_product_id_wareho_fkey" FOREIGN KEY ("tenant_id", "stock_id", "product_id", "warehouse_id", "lot_id", "bin_id") REFERENCES "inventory_stocks"("tenant_id", "id", "product_id", "warehouse_id", "lot_id", "bin_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_tenant_id_fulfillment_item_id_wareho_fkey" FOREIGN KEY ("tenant_id", "fulfillment_item_id", "warehouse_id", "product_id") REFERENCES "fulfillment_order_items"("tenant_id", "id", "warehouse_id", "product_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "fulfillment_item_lots" ADD CONSTRAINT "fulfillment_item_lots_pick_wave_id_warehouse_id_fkey" FOREIGN KEY ("pick_wave_id", "warehouse_id") REFERENCES "pick_waves"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_waves" ADD CONSTRAINT "pick_waves_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_waves" ADD CONSTRAINT "pick_waves_created_by_platform_user_id_fkey" FOREIGN KEY ("created_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_waves" ADD CONSTRAINT "pick_waves_assigned_to_platform_user_id_fkey" FOREIGN KEY ("assigned_to_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_confirmations" ADD CONSTRAINT "pick_confirmations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_confirmations" ADD CONSTRAINT "pick_confirmations_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_confirmations" ADD CONSTRAINT "pick_confirmations_tenant_id_fulfillment_item_lot_id_wareh_fkey" FOREIGN KEY ("tenant_id", "fulfillment_item_lot_id", "warehouse_id") REFERENCES "fulfillment_item_lots"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "pick_confirmations" ADD CONSTRAINT "pick_confirmations_picked_by_platform_user_id_fkey" FOREIGN KEY ("picked_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_records" ADD CONSTRAINT "packing_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_records" ADD CONSTRAINT "packing_records_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_records" ADD CONSTRAINT "packing_records_tenant_id_fulfillment_order_id_warehouse_i_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id", "warehouse_id") REFERENCES "fulfillment_orders"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_records" ADD CONSTRAINT "packing_records_packed_by_platform_user_id_fkey" FOREIGN KEY ("packed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_material_usages" ADD CONSTRAINT "packing_material_usages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_material_usages" ADD CONSTRAINT "packing_material_usages_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "packing_material_usages" ADD CONSTRAINT "packing_material_usages_tenant_id_packing_record_id_wareho_fkey" FOREIGN KEY ("tenant_id", "packing_record_id", "warehouse_id") REFERENCES "packing_records"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifests" ADD CONSTRAINT "manifests_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifests" ADD CONSTRAINT "manifests_carrier_account_id_warehouse_id_fkey" FOREIGN KEY ("carrier_account_id", "warehouse_id") REFERENCES "carrier_accounts"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifests" ADD CONSTRAINT "manifests_signed_by_platform_user_id_fkey" FOREIGN KEY ("signed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifest_shipments" ADD CONSTRAINT "manifest_shipments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifest_shipments" ADD CONSTRAINT "manifest_shipments_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifest_shipments" ADD CONSTRAINT "manifest_shipments_manifest_id_warehouse_id_fkey" FOREIGN KEY ("manifest_id", "warehouse_id") REFERENCES "manifests"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manifest_shipments" ADD CONSTRAINT "manifest_shipments_tenant_id_shipment_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id", "warehouse_id") REFERENCES "shipments"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "carrier_accounts" ADD CONSTRAINT "carrier_accounts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "carrier_accounts" ADD CONSTRAINT "carrier_accounts_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_orders" ADD CONSTRAINT "return_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_orders" ADD CONSTRAINT "return_orders_origin_warehouse_id_fkey" FOREIGN KEY ("origin_warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_orders" ADD CONSTRAINT "return_orders_tenant_id_fulfillment_order_id_origin_wareho_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id", "origin_warehouse_id") REFERENCES "fulfillment_orders"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_orders" ADD CONSTRAINT "return_orders_authorized_by_platform_user_id_fkey" FOREIGN KEY ("authorized_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_tenant_id_fulfillment_item_lot_id_warehouse_i_fkey" FOREIGN KEY ("tenant_id", "fulfillment_item_lot_id", "warehouse_id") REFERENCES "fulfillment_item_lots"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_tenant_id_return_order_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "return_order_id", "warehouse_id") REFERENCES "return_orders"("tenant_id", "id", "origin_warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_inspected_by_platform_user_id_fkey" FOREIGN KEY ("inspected_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "return_lines" ADD CONSTRAINT "return_lines_reviewed_by_platform_user_id_fkey" FOREIGN KEY ("reviewed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_disposition_requests" ADD CONSTRAINT "stock_disposition_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_disposition_requests" ADD CONSTRAINT "stock_disposition_requests_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_disposition_requests" ADD CONSTRAINT "stock_disposition_requests_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "product_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_disposition_requests" ADD CONSTRAINT "stock_disposition_requests_tenant_id_stock_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "stock_id", "warehouse_id") REFERENCES "inventory_stocks"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_disposition_requests" ADD CONSTRAINT "stock_disposition_requests_tenant_id_consented_by_user_id_fkey" FOREIGN KEY ("tenant_id", "consented_by_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "stock_disposition_requests" ADD CONSTRAINT "stock_disposition_requests_approved_by_platform_user_id_fkey" FOREIGN KEY ("approved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_counts" ADD CONSTRAINT "cycle_counts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_counts" ADD CONSTRAINT "cycle_counts_assigned_to_platform_user_id_fkey" FOREIGN KEY ("assigned_to_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_counts" ADD CONSTRAINT "cycle_counts_approved_by_platform_user_id_fkey" FOREIGN KEY ("approved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_count_lines" ADD CONSTRAINT "cycle_count_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_count_lines" ADD CONSTRAINT "cycle_count_lines_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_count_lines" ADD CONSTRAINT "cycle_count_lines_tenant_id_stock_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "stock_id", "warehouse_id") REFERENCES "inventory_stocks"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cycle_count_lines" ADD CONSTRAINT "cycle_count_lines_cycle_count_id_warehouse_id_fkey" FOREIGN KEY ("cycle_count_id", "warehouse_id") REFERENCES "cycle_counts"("id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_fulfillment_order_id_fkey" FOREIGN KEY ("tenant_id", "fulfillment_order_id") REFERENCES "fulfillment_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_return_order_id_fkey" FOREIGN KEY ("tenant_id", "return_order_id") REFERENCES "return_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_tenant_id_carrier_dispute_id_fkey" FOREIGN KEY ("tenant_id", "carrier_dispute_id") REFERENCES "dispute_tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_investigated_by_platform_user_id_fkey" FOREIGN KEY ("investigated_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_approved_by_platform_user_id_fkey" FOREIGN KEY ("approved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "billable_events" ADD CONSTRAINT "billable_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "billable_events" ADD CONSTRAINT "billable_events_service_tariff_version_id_fkey" FOREIGN KEY ("service_tariff_version_id") REFERENCES "service_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "billable_events" ADD CONSTRAINT "billable_events_freight_tariff_version_id_fkey" FOREIGN KEY ("freight_tariff_version_id") REFERENCES "seller_freight_tariff_versions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_tenant_id_contract_id_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenant_id_billable_event_id_fkey" FOREIGN KEY ("tenant_id", "billable_event_id") REFERENCES "billable_events"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_ledger_entries" ADD CONSTRAINT "seller_ledger_entries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "seller_ledger_entries" ADD CONSTRAINT "seller_ledger_entries_tenant_id_reverses_entry_id_fkey" FOREIGN KEY ("tenant_id", "reverses_entry_id") REFERENCES "seller_ledger_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_obligations" ADD CONSTRAINT "payment_obligations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_obligations" ADD CONSTRAINT "payment_obligations_tenant_id_contract_id_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "seller_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_obligations" ADD CONSTRAINT "payment_obligations_tenant_id_invoice_id_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_verified_by_platform_user_id_fkey" FOREIGN KEY ("verified_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_payment_transaction_id_fkey" FOREIGN KEY ("tenant_id", "payment_transaction_id") REFERENCES "payment_transactions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_payment_obligation_id_fkey" FOREIGN KEY ("tenant_id", "payment_obligation_id") REFERENCES "payment_obligations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_notifications" ADD CONSTRAINT "payment_notifications_payment_transaction_id_fkey" FOREIGN KEY ("payment_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_statements" ADD CONSTRAINT "payout_statements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_statements" ADD CONSTRAINT "payout_statements_tenant_id_confirmed_by_user_id_fkey" FOREIGN KEY ("tenant_id", "confirmed_by_user_id") REFERENCES "users"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_statements" ADD CONSTRAINT "payout_statements_approved_by_platform_user_id_fkey" FOREIGN KEY ("approved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_tenant_id_ledger_entry_id_fkey" FOREIGN KEY ("tenant_id", "ledger_entry_id") REFERENCES "seller_ledger_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_tenant_id_statement_id_fkey" FOREIGN KEY ("tenant_id", "statement_id") REFERENCES "payout_statements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_lines" ADD CONSTRAINT "payout_lines_tenant_id_carry_forward_from_line_id_fkey" FOREIGN KEY ("tenant_id", "carry_forward_from_line_id") REFERENCES "payout_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_disputes" ADD CONSTRAINT "payout_disputes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_disputes" ADD CONSTRAINT "payout_disputes_tenant_id_payout_line_id_fkey" FOREIGN KEY ("tenant_id", "payout_line_id") REFERENCES "payout_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_disputes" ADD CONSTRAINT "payout_disputes_tenant_id_adjustment_entry_id_fkey" FOREIGN KEY ("tenant_id", "adjustment_entry_id") REFERENCES "seller_ledger_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_disputes" ADD CONSTRAINT "payout_disputes_resolved_by_platform_user_id_fkey" FOREIGN KEY ("resolved_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_tenant_id_statement_id_fkey" FOREIGN KEY ("tenant_id", "statement_id") REFERENCES "payout_statements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payout_transfers" ADD CONSTRAINT "payout_transfers_confirmed_by_platform_user_id_fkey" FOREIGN KEY ("confirmed_by_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_daily_snapshots" ADD CONSTRAINT "inventory_daily_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_daily_snapshots" ADD CONSTRAINT "inventory_daily_snapshots_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "inventory_daily_snapshots" ADD CONSTRAINT "inventory_daily_snapshots_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "reconciliation_postings" ADD CONSTRAINT "reconciliation_postings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "reconciliation_postings" ADD CONSTRAINT "reconciliation_postings_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "reconciliation_postings" ADD CONSTRAINT "reconciliation_postings_tenant_id_reconciliation_record_id_fkey" FOREIGN KEY ("tenant_id", "reconciliation_record_id") REFERENCES "reconciliation_records"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "reconciliation_postings" ADD CONSTRAINT "reconciliation_postings_tenant_id_reverses_posting_id_fkey" FOREIGN KEY ("tenant_id", "reverses_posting_id") REFERENCES "reconciliation_postings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_tenant_id_return_order_id_warehouse_fkey" FOREIGN KEY ("tenant_id", "return_order_id", "warehouse_id") REFERENCES "return_orders"("tenant_id", "id", "origin_warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_tenant_id_dispatch_attempt_id_wareh_fkey" FOREIGN KEY ("tenant_id", "dispatch_attempt_id", "warehouse_id") REFERENCES "dispatch_attempts"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_tenant_id_stock_disposition_request_fkey" FOREIGN KEY ("tenant_id", "stock_disposition_request_id", "warehouse_id") REFERENCES "stock_disposition_requests"("tenant_id", "id", "warehouse_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "operational_exceptions" ADD CONSTRAINT "operational_exceptions_assigned_to_platform_user_id_fkey" FOREIGN KEY ("assigned_to_platform_user_id") REFERENCES "platform_users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "forecasts" ADD CONSTRAINT "forecasts_tenant_id_product_id_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "products"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "warehouses" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE "warehouse_blackouts" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE "routing_rules" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE "routing_rule_versions" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE "rule_simulation_logs" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE "fallback_chains" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE "reconciliation_batches" ALTER COLUMN ownership_scope SET DEFAULT 'PLATFORM';
ALTER TABLE inventory_stocks ALTER COLUMN position_kind SET DEFAULT 'LOT_BIN';
UPDATE shipments SET active = false, booking_state = CASE WHEN cancelled_at IS NOT NULL THEN 'CANCELLED'::"BookingState" ELSE 'COMPLETED'::"BookingState" END WHERE cancelled_at IS NOT NULL OR delivered_at IS NOT NULL;
UPDATE shipments target SET warehouse_id=fo.warehouse_id FROM fulfillment_orders fo WHERE fo.id=target.fulfillment_order_id;
UPDATE dispatch_attempts target SET warehouse_id=fo.warehouse_id FROM fulfillment_orders fo WHERE fo.id=target.fulfillment_order_id;
UPDATE dispatch_decisions target SET warehouse_id=fo.warehouse_id FROM fulfillment_orders fo WHERE fo.id=target.fulfillment_order_id;
COMMIT;
