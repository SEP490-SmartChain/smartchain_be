-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'LOCKED');

-- CreateEnum
CREATE TYPE "UserTokenType" AS ENUM ('EMAIL_VERIFY', 'PASSWORD_RESET', 'INVITATION');

-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED', 'EXHAUSTED');

-- CreateEnum
CREATE TYPE "ApiKeyStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateEnum
CREATE TYPE "DeploymentEnvironment" AS ENUM ('SANDBOX', 'PRODUCTION');

-- CreateEnum
CREATE TYPE "IntegrationAuthType" AS ENUM ('API_KEY', 'BASIC', 'OAUTH2');

-- CreateEnum
CREATE TYPE "IntegrationConnectionStatus" AS ENUM ('UNVERIFIED', 'CONNECTED', 'FAILED', 'REVOKED');

-- CreateEnum
CREATE TYPE "WarehouseStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "AdminDivisionType" AS ENUM ('PROVINCE', 'DISTRICT', 'WARD');

-- CreateEnum
CREATE TYPE "TransportMode" AS ENUM ('ROAD', 'AIR', 'SEA', 'MULTIMODAL');

-- CreateEnum
CREATE TYPE "CarrierCredentialAuthType" AS ENUM ('API_TOKEN', 'BASIC', 'OAUTH2');

-- CreateEnum
CREATE TYPE "CarrierCredentialStatus" AS ENUM ('UNVERIFIED', 'CONNECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "InventoryReservationStatus" AS ENUM ('ACTIVE', 'RELEASED', 'CONSUMED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "InventoryTransactionType" AS ENUM ('IN', 'OUT', 'ADJUST', 'RESERVE', 'RELEASE', 'RETURN');

-- CreateEnum
CREATE TYPE "ShippingFeePayer" AS ENUM ('SENDER', 'RECIPIENT');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('RECEIVED', 'MANUAL_REVIEW', 'ALLOCATING', 'ALLOCATED', 'DISPATCHED', 'IN_TRANSIT', 'PARTIALLY_DELIVERED', 'DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "FulfillmentOrderStatus" AS ENUM ('CREATED', 'STOCK_RESERVED', 'RATED', 'DISPATCHED', 'ALLOCATION_FAILED', 'DISPATCH_FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DispatchAttemptOutcome" AS ENUM ('SUCCESS', 'TIMEOUT', 'HTTP_ERROR', 'VALIDATION_ERROR', 'CIRCUIT_OPEN');

-- CreateEnum
CREATE TYPE "ReconciliationBatchStatus" AS ENUM ('PROCESSING', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReconciliationMatchStatus" AS ENUM ('AUTO_MATCHED', 'NOT_FOUND');

-- CreateEnum
CREATE TYPE "DisputeTicketStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "DisputeTicketItemStatus" AS ENUM ('PENDING', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "JobExecutionStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED', 'DLQ');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_plans" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "order_quota" INTEGER NOT NULL,
    "api_call_quota" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "subscription_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_usage_counters" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "order_count" INTEGER NOT NULL DEFAULT 0,
    "api_call_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tenant_usage_counters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "email_verified_at" TIMESTAMPTZ(6),
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "platform_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" "UserTokenType" NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_settings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "tenant_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "event_types" TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "endpoint_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "response_code" INTEGER,
    "last_error" TEXT,
    "next_attempt_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_api_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "status" "ApiKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(6),
    "last_used_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "tenant_api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "environment" "DeploymentEnvironment" NOT NULL,
    "auth_type" "IntegrationAuthType" NOT NULL,
    "encrypted_credentials" JSONB NOT NULL,
    "access_token_expires_at" TIMESTAMPTZ(6),
    "status" "IntegrationConnectionStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "last_sync_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "integration_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "province_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "ward_code" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "daily_capacity" INTEGER NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "status" "WarehouseStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_blackouts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "start_at" TIMESTAMPTZ(6) NOT NULL,
    "end_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warehouse_blackouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "weight_g" INTEGER NOT NULL,
    "length_cm" DECIMAL(8,2) NOT NULL,
    "width_cm" DECIMAL(8,2) NOT NULL,
    "height_cm" DECIMAL(8,2) NOT NULL,
    "declared_value" DECIMAL(14,2) NOT NULL,
    "is_fragile" BOOLEAN NOT NULL DEFAULT false,
    "contains_liquid" BOOLEAN NOT NULL DEFAULT false,
    "contains_battery" BOOLEAN NOT NULL DEFAULT false,
    "is_magnetic" BOOLEAN NOT NULL DEFAULT false,
    "is_dangerous_goods" BOOLEAN NOT NULL DEFAULT false,
    "dangerous_goods_code" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_divisions" (
    "code" TEXT NOT NULL,
    "type" "AdminDivisionType" NOT NULL,
    "parent_code" TEXT,
    "name" TEXT NOT NULL,
    "name_normalized" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "admin_divisions_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "carriers" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logo_url" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "carriers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_endpoints" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "environment" "DeploymentEnvironment" NOT NULL,
    "base_url" TEXT NOT NULL,
    "api_version" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "carrier_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_services" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "transport_mode" "TransportMode" NOT NULL,
    "volumetric_divisor" INTEGER NOT NULL,
    "max_weight_g" INTEGER,
    "max_length_cm" DECIMAL(8,2),
    "max_width_cm" DECIMAL(8,2),
    "max_height_cm" DECIMAL(8,2),
    "max_dimension_sum_cm" DECIMAL(8,2),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "carrier_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "standard_shipment_statuses" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_terminal" BOOLEAN NOT NULL DEFAULT false,
    "triggers_reconciliation" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "standard_shipment_statuses_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "carrier_status_mappings" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "carrier_code" TEXT NOT NULL,
    "standard_status" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "carrier_status_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_location_mappings" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "division_code" TEXT NOT NULL,
    "carrier_location_code" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "carrier_location_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_blackout_zones" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "carrier_id" UUID NOT NULL,
    "division_code" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "start_at" TIMESTAMPTZ(6),
    "end_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "carrier_blackout_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_carrier_credentials" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "environment" "DeploymentEnvironment" NOT NULL,
    "auth_type" "CarrierCredentialAuthType" NOT NULL,
    "encrypted_credentials" JSONB NOT NULL,
    "access_token_expires_at" TIMESTAMPTZ(6),
    "masked_preview" TEXT NOT NULL,
    "status" "CarrierCredentialStatus" NOT NULL DEFAULT 'UNVERIFIED',
    "last_ping_at" TIMESTAMPTZ(6),
    "last_ping_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "tenant_carrier_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warehouse_carrier_credentials" (
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "credential_id" UUID NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warehouse_carrier_credentials_pkey" PRIMARY KEY ("warehouse_id","credential_id")
);

-- CreateTable
CREATE TABLE "inventory_stocks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "on_hand_qty" INTEGER NOT NULL DEFAULT 0,
    "reserved_qty" INTEGER NOT NULL DEFAULT 0,
    "available_qty" INTEGER GENERATED ALWAYS AS ("on_hand_qty" - "reserved_qty") STORED,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_stocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_reservations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "status" "InventoryReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_transactions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "type" "InventoryTransactionType" NOT NULL,
    "on_hand_delta" INTEGER NOT NULL,
    "reserved_delta" INTEGER NOT NULL,
    "on_hand_after" INTEGER NOT NULL,
    "reserved_after" INTEGER NOT NULL,
    "ref_type" TEXT NOT NULL,
    "ref_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "inventory_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routing_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "condition" JSONB NOT NULL,
    "action" JSONB NOT NULL,
    "priority" INTEGER NOT NULL,
    "stop_on_match" BOOLEAN NOT NULL DEFAULT true,
    "current_version" INTEGER NOT NULL DEFAULT 1,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "routing_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routing_rule_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "routing_rule_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_simulation_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "input" JSONB NOT NULL,
    "output" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rule_simulation_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fallback_chains" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "fallback_chains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fallback_chain_items" (
    "chain_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "carrier_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fallback_chain_items_pkey" PRIMARY KEY ("chain_id","position")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "external_order_code" TEXT NOT NULL,
    "source_channel" TEXT NOT NULL,
    "recipient_name" TEXT NOT NULL,
    "recipient_phone" TEXT NOT NULL,
    "recipient_address" TEXT NOT NULL,
    "to_province_code" TEXT NOT NULL,
    "to_district_code" TEXT NOT NULL,
    "to_ward_code" TEXT NOT NULL,
    "address_normalized_at" TIMESTAMPTZ(6),
    "declared_value" DECIMAL(14,2) NOT NULL,
    "cod_amount" DECIMAL(14,2) NOT NULL,
    "total_amount" DECIMAL(14,2) NOT NULL,
    "shipping_fee_payer" "ShippingFeePayer" NOT NULL,
    "customer_shipping_fee" DECIMAL(14,2) NOT NULL,
    "delivery_note" TEXT,
    "internal_note" TEXT,
    "status" "OrderStatus" NOT NULL DEFAULT 'RECEIVED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "parent_order_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "sequence_no" INTEGER NOT NULL,
    "cod_amount" DECIMAL(14,2) NOT NULL,
    "chargeable_weight_g" INTEGER NOT NULL,
    "status" "FulfillmentOrderStatus" NOT NULL DEFAULT 'CREATED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fulfillment_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fulfillment_order_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fulfillment_order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_status_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "from_status" "OrderStatus",
    "to_status" "OrderStatus" NOT NULL,
    "changed_by" UUID,
    "reason" TEXT,
    "changed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "order_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "response_status" INTEGER NOT NULL,
    "response_body" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_zones" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "from_province" TEXT NOT NULL,
    "to_province" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    "eta_days" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "carrier_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_rate_cards" (
    "id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "tenant_id" UUID,
    "service_id" UUID NOT NULL,
    "zone" TEXT NOT NULL,
    "base_weight_g" INTEGER NOT NULL,
    "base_price" DECIMAL(14,2) NOT NULL,
    "step_weight_g" INTEGER NOT NULL,
    "step_price" DECIMAL(14,2) NOT NULL,
    "max_weight_g" INTEGER,
    "effective_at" TIMESTAMPTZ(6) NOT NULL,
    "effective_to" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "carrier_rate_cards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_quotes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "quoted_price" DECIMAL(14,2),
    "is_selected" BOOLEAN NOT NULL DEFAULT false,
    "error_code" TEXT,
    "duration_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "rate_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_decisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "matched_rule_id" UUID,
    "rule_version" INTEGER,
    "selected_carrier_id" UUID NOT NULL,
    "selected_service_id" UUID NOT NULL,
    "selected_credential_id" UUID NOT NULL,
    "decision_reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "dispatch_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch_attempts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "attempt_no" INTEGER NOT NULL,
    "carrier_id" UUID NOT NULL,
    "credential_id" UUID NOT NULL,
    "is_fallback" BOOLEAN NOT NULL DEFAULT false,
    "outcome" "DispatchAttemptOutcome" NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "dispatch_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "fulfillment_order_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "credential_id" UUID NOT NULL,
    "tracking_number" TEXT NOT NULL,
    "label_url" TEXT,
    "chargeable_weight_g" INTEGER NOT NULL,
    "shipping_fee" DECIMAL(14,2) NOT NULL,
    "status" TEXT NOT NULL,
    "picked_up_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "external_event_id" TEXT NOT NULL,
    "event_code" TEXT NOT NULL,
    "standard_status" TEXT NOT NULL,
    "event_time" TIMESTAMPTZ(6) NOT NULL,
    "location" TEXT,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_batches" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "file_path" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "processed_rows" INTEGER NOT NULL DEFAULT 0,
    "status" "ReconciliationBatchStatus" NOT NULL DEFAULT 'PROCESSING',
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reconciliation_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "tracking_number" TEXT NOT NULL,
    "shipment_id" UUID,
    "expected_fee" DECIMAL(14,2) NOT NULL,
    "actual_fee" DECIMAL(14,2) NOT NULL,
    "fee_difference" DECIMAL(14,2) NOT NULL,
    "expected_cod_amount" DECIMAL(14,2) NOT NULL,
    "actual_collected_cod_amount" DECIMAL(14,2),
    "actual_remitted_cod_amount" DECIMAL(14,2),
    "cod_difference" DECIMAL(14,2),
    "expected_chargeable_weight_g" INTEGER NOT NULL,
    "actual_chargeable_weight_g" INTEGER,
    "weight_difference_g" INTEGER,
    "match_status" "ReconciliationMatchStatus" NOT NULL,
    "discrepancy_types" TEXT[],
    "raw_data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reconciliation_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_match_overrides" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "original_tracking_number" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "matched_by" UUID NOT NULL,
    "matched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "reconciliation_match_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispute_tickets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "carrier_id" UUID NOT NULL,
    "status" "DisputeTicketStatus" NOT NULL DEFAULT 'OPEN',
    "total_difference" DECIMAL(14,2) NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "dispute_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispute_ticket_items" (
    "ticket_id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_status" "DisputeTicketItemStatus" NOT NULL DEFAULT 'PENDING',
    "accepted_amount" DECIMAL(14,2),
    "rejected_amount" DECIMAL(14,2),
    "resolution_note" TEXT,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "dispute_ticket_items_pkey" PRIMARY KEY ("ticket_id","record_id")
);

-- CreateTable
CREATE TABLE "integration_failures" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "error_code" TEXT NOT NULL,
    "http_status" INTEGER,
    "endpoint" TEXT NOT NULL,
    "fulfillment_order_id" UUID,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "integration_failures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_executions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "queue_name" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "status" "JobExecutionStatus" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "job_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "key" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "template_key" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_plans_code_key" ON "subscription_plans"("code");

-- CreateIndex
CREATE INDEX "tenant_subscriptions_tenant_id_status_idx" ON "tenant_subscriptions"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "tenant_subscriptions_plan_id_idx" ON "tenant_subscriptions"("plan_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_usage_counters_tenant_id_period_key" ON "tenant_usage_counters"("tenant_id", "period");

-- CreateIndex
CREATE INDEX "users_tenant_id_status_idx" ON "users"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "users_tenant_id_email_key" ON "users"("tenant_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "platform_users_email_key" ON "platform_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "user_tokens_token_hash_key" ON "user_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "user_tokens_tenant_id_user_id_type_idx" ON "user_tokens"("tenant_id", "user_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");

-- CreateIndex
CREATE INDEX "role_permissions_permission_id_idx" ON "role_permissions"("permission_id");

-- CreateIndex
CREATE INDEX "user_roles_tenant_id_user_id_idx" ON "user_roles"("tenant_id", "user_id");

-- CreateIndex
CREATE INDEX "user_roles_role_id_idx" ON "user_roles"("role_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_tenant_id_user_id_idx" ON "refresh_tokens"("tenant_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_settings_tenant_id_key_key" ON "tenant_settings"("tenant_id", "key");

-- CreateIndex
CREATE INDEX "webhook_endpoints_tenant_id_is_active_idx" ON "webhook_endpoints"("tenant_id", "is_active");

-- CreateIndex
CREATE INDEX "webhook_deliveries_tenant_id_status_next_attempt_at_idx" ON "webhook_deliveries"("tenant_id", "status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "webhook_deliveries_endpoint_id_idx" ON "webhook_deliveries"("endpoint_id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_event_id_idx" ON "webhook_deliveries"("event_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_api_keys_key_prefix_key" ON "tenant_api_keys"("key_prefix");

-- CreateIndex
CREATE INDEX "tenant_api_keys_tenant_id_status_idx" ON "tenant_api_keys"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "integration_connections_tenant_id_provider_status_idx" ON "integration_connections"("tenant_id", "provider", "status");

-- CreateIndex
CREATE INDEX "warehouses_tenant_id_status_priority_idx" ON "warehouses"("tenant_id", "status", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_tenant_id_code_key" ON "warehouses"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "warehouse_blackouts_tenant_id_warehouse_id_start_at_end_at_idx" ON "warehouse_blackouts"("tenant_id", "warehouse_id", "start_at", "end_at");

-- CreateIndex
CREATE INDEX "products_tenant_id_sku_idx" ON "products"("tenant_id", "sku");

-- CreateIndex
CREATE INDEX "products_tenant_id_is_active_idx" ON "products"("tenant_id", "is_active");

-- CreateIndex
CREATE INDEX "admin_divisions_parent_code_idx" ON "admin_divisions"("parent_code");

-- CreateIndex
CREATE INDEX "admin_divisions_type_name_normalized_idx" ON "admin_divisions"("type", "name_normalized");

-- CreateIndex
CREATE UNIQUE INDEX "carriers_code_key" ON "carriers"("code");

-- CreateIndex
CREATE INDEX "carrier_endpoints_carrier_id_environment_is_active_idx" ON "carrier_endpoints"("carrier_id", "environment", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_endpoints_carrier_id_environment_api_version_key" ON "carrier_endpoints"("carrier_id", "environment", "api_version");

-- CreateIndex
CREATE INDEX "carrier_services_carrier_id_is_active_idx" ON "carrier_services"("carrier_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_services_carrier_id_code_key" ON "carrier_services"("carrier_id", "code");

-- CreateIndex
CREATE INDEX "carrier_status_mappings_standard_status_idx" ON "carrier_status_mappings"("standard_status");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_status_mappings_carrier_id_carrier_code_key" ON "carrier_status_mappings"("carrier_id", "carrier_code");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_location_mappings_carrier_id_division_code_key" ON "carrier_location_mappings"("carrier_id", "division_code");

-- CreateIndex
CREATE INDEX "carrier_blackout_zones_tenant_id_carrier_id_division_code_i_idx" ON "carrier_blackout_zones"("tenant_id", "carrier_id", "division_code", "is_active");

-- CreateIndex
CREATE INDEX "tenant_carrier_credentials_tenant_id_carrier_id_environment_idx" ON "tenant_carrier_credentials"("tenant_id", "carrier_id", "environment", "name");

-- CreateIndex
CREATE INDEX "tenant_carrier_credentials_tenant_id_status_idx" ON "tenant_carrier_credentials"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "warehouse_carrier_credentials_tenant_id_warehouse_id_is_act_idx" ON "warehouse_carrier_credentials"("tenant_id", "warehouse_id", "is_active");

-- CreateIndex
CREATE INDEX "warehouse_carrier_credentials_credential_id_idx" ON "warehouse_carrier_credentials"("credential_id");

-- CreateIndex
CREATE INDEX "inventory_stocks_tenant_id_product_id_available_qty_idx" ON "inventory_stocks"("tenant_id", "product_id", "available_qty");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_stocks_warehouse_id_product_id_key" ON "inventory_stocks"("warehouse_id", "product_id");

-- CreateIndex
CREATE INDEX "inventory_reservations_tenant_id_status_expires_at_idx" ON "inventory_reservations"("tenant_id", "status", "expires_at");

-- CreateIndex
CREATE INDEX "inventory_reservations_fulfillment_order_id_idx" ON "inventory_reservations"("fulfillment_order_id");

-- CreateIndex
CREATE INDEX "inventory_reservations_warehouse_id_product_id_idx" ON "inventory_reservations"("warehouse_id", "product_id");

-- CreateIndex
CREATE INDEX "inventory_transactions_tenant_id_product_id_warehouse_id_cr_idx" ON "inventory_transactions"("tenant_id", "product_id", "warehouse_id", "created_at");

-- CreateIndex
CREATE INDEX "inventory_transactions_tenant_id_ref_type_ref_id_idx" ON "inventory_transactions"("tenant_id", "ref_type", "ref_id");

-- CreateIndex
CREATE INDEX "routing_rules_tenant_id_is_active_priority_idx" ON "routing_rules"("tenant_id", "is_active", "priority");

-- CreateIndex
CREATE INDEX "routing_rule_versions_tenant_id_rule_id_idx" ON "routing_rule_versions"("tenant_id", "rule_id");

-- CreateIndex
CREATE INDEX "routing_rule_versions_created_by_idx" ON "routing_rule_versions"("created_by");

-- CreateIndex
CREATE UNIQUE INDEX "routing_rule_versions_rule_id_version_key" ON "routing_rule_versions"("rule_id", "version");

-- CreateIndex
CREATE INDEX "rule_simulation_logs_tenant_id_rule_id_created_at_idx" ON "rule_simulation_logs"("tenant_id", "rule_id", "created_at");

-- CreateIndex
CREATE INDEX "rule_simulation_logs_created_by_idx" ON "rule_simulation_logs"("created_by");

-- CreateIndex
CREATE INDEX "fallback_chains_tenant_id_is_active_is_default_idx" ON "fallback_chains"("tenant_id", "is_active", "is_default");

-- CreateIndex
CREATE INDEX "fallback_chain_items_carrier_id_idx" ON "fallback_chain_items"("carrier_id");

-- CreateIndex
CREATE INDEX "fallback_chain_items_service_id_idx" ON "fallback_chain_items"("service_id");

-- CreateIndex
CREATE INDEX "orders_tenant_id_status_created_at_idx" ON "orders"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_tenant_id_external_order_code_key" ON "orders"("tenant_id", "external_order_code");

-- CreateIndex
CREATE INDEX "order_items_tenant_id_order_id_idx" ON "order_items"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "order_items_product_id_idx" ON "order_items"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_order_id_product_id_key" ON "order_items"("order_id", "product_id");

-- CreateIndex
CREATE INDEX "fulfillment_orders_tenant_id_status_created_at_idx" ON "fulfillment_orders"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "fulfillment_orders_warehouse_id_idx" ON "fulfillment_orders"("warehouse_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_orders_parent_order_id_sequence_no_key" ON "fulfillment_orders"("parent_order_id", "sequence_no");

-- CreateIndex
CREATE INDEX "fulfillment_order_items_tenant_id_fulfillment_order_id_idx" ON "fulfillment_order_items"("tenant_id", "fulfillment_order_id");

-- CreateIndex
CREATE INDEX "fulfillment_order_items_product_id_idx" ON "fulfillment_order_items"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "fulfillment_order_items_fulfillment_order_id_product_id_key" ON "fulfillment_order_items"("fulfillment_order_id", "product_id");

-- CreateIndex
CREATE INDEX "order_status_history_tenant_id_order_id_changed_at_idx" ON "order_status_history"("tenant_id", "order_id", "changed_at");

-- CreateIndex
CREATE INDEX "order_status_history_changed_by_idx" ON "order_status_history"("changed_by");

-- CreateIndex
CREATE INDEX "idempotency_keys_tenant_id_expires_at_idx" ON "idempotency_keys"("tenant_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_scope_key_key" ON "idempotency_keys"("tenant_id", "scope", "key");

-- CreateIndex
CREATE UNIQUE INDEX "carrier_zones_carrier_id_from_province_to_province_key" ON "carrier_zones"("carrier_id", "from_province", "to_province");

-- CreateIndex
CREATE INDEX "carrier_rate_cards_tenant_id_carrier_id_service_id_zone_eff_idx" ON "carrier_rate_cards"("tenant_id", "carrier_id", "service_id", "zone", "effective_at");

-- CreateIndex
CREATE INDEX "rate_quotes_tenant_id_fulfillment_order_id_idx" ON "rate_quotes"("tenant_id", "fulfillment_order_id");

-- CreateIndex
CREATE INDEX "rate_quotes_carrier_id_service_id_idx" ON "rate_quotes"("carrier_id", "service_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_decisions_fulfillment_order_id_key" ON "dispatch_decisions"("fulfillment_order_id");

-- CreateIndex
CREATE INDEX "dispatch_decisions_tenant_id_created_at_idx" ON "dispatch_decisions"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "dispatch_decisions_matched_rule_id_idx" ON "dispatch_decisions"("matched_rule_id");

-- CreateIndex
CREATE INDEX "dispatch_decisions_selected_carrier_id_idx" ON "dispatch_decisions"("selected_carrier_id");

-- CreateIndex
CREATE INDEX "dispatch_decisions_selected_service_id_idx" ON "dispatch_decisions"("selected_service_id");

-- CreateIndex
CREATE INDEX "dispatch_decisions_selected_credential_id_idx" ON "dispatch_decisions"("selected_credential_id");

-- CreateIndex
CREATE INDEX "dispatch_attempts_tenant_id_created_at_idx" ON "dispatch_attempts"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "dispatch_attempts_carrier_id_outcome_idx" ON "dispatch_attempts"("carrier_id", "outcome");

-- CreateIndex
CREATE INDEX "dispatch_attempts_credential_id_idx" ON "dispatch_attempts"("credential_id");

-- CreateIndex
CREATE UNIQUE INDEX "dispatch_attempts_fulfillment_order_id_attempt_no_key" ON "dispatch_attempts"("fulfillment_order_id", "attempt_no");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_fulfillment_order_id_key" ON "shipments"("fulfillment_order_id");

-- CreateIndex
CREATE INDEX "shipments_tenant_id_status_created_at_idx" ON "shipments"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "shipments_credential_id_idx" ON "shipments"("credential_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_carrier_id_tracking_number_key" ON "shipments"("carrier_id", "tracking_number");

-- CreateIndex
CREATE INDEX "tracking_events_tenant_id_shipment_id_event_time_idx" ON "tracking_events"("tenant_id", "shipment_id", "event_time");

-- CreateIndex
CREATE INDEX "tracking_events_standard_status_idx" ON "tracking_events"("standard_status");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_events_shipment_id_external_event_id_key" ON "tracking_events"("shipment_id", "external_event_id");

-- CreateIndex
CREATE INDEX "reconciliation_batches_tenant_id_status_created_at_idx" ON "reconciliation_batches"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "reconciliation_batches_carrier_id_idx" ON "reconciliation_batches"("carrier_id");

-- CreateIndex
CREATE INDEX "reconciliation_batches_uploaded_by_idx" ON "reconciliation_batches"("uploaded_by");

-- CreateIndex
CREATE INDEX "reconciliation_records_tenant_id_match_status_idx" ON "reconciliation_records"("tenant_id", "match_status");

-- CreateIndex
CREATE INDEX "reconciliation_records_tenant_id_tracking_number_idx" ON "reconciliation_records"("tenant_id", "tracking_number");

-- CreateIndex
CREATE INDEX "reconciliation_records_shipment_id_idx" ON "reconciliation_records"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_records_batch_id_row_number_key" ON "reconciliation_records"("batch_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "reconciliation_match_overrides_record_id_key" ON "reconciliation_match_overrides"("record_id");

-- CreateIndex
CREATE INDEX "reconciliation_match_overrides_tenant_id_matched_at_idx" ON "reconciliation_match_overrides"("tenant_id", "matched_at");

-- CreateIndex
CREATE INDEX "reconciliation_match_overrides_shipment_id_idx" ON "reconciliation_match_overrides"("shipment_id");

-- CreateIndex
CREATE INDEX "reconciliation_match_overrides_matched_by_idx" ON "reconciliation_match_overrides"("matched_by");

-- CreateIndex
CREATE INDEX "dispute_tickets_tenant_id_status_created_at_idx" ON "dispute_tickets"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "dispute_tickets_carrier_id_idx" ON "dispute_tickets"("carrier_id");

-- CreateIndex
CREATE INDEX "dispute_tickets_created_by_idx" ON "dispute_tickets"("created_by");

-- CreateIndex
CREATE UNIQUE INDEX "dispute_tickets_tenant_id_code_key" ON "dispute_tickets"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "dispute_ticket_items_tenant_id_item_status_idx" ON "dispute_ticket_items"("tenant_id", "item_status");

-- CreateIndex
CREATE INDEX "dispute_ticket_items_record_id_idx" ON "dispute_ticket_items"("record_id");

-- CreateIndex
CREATE INDEX "integration_failures_tenant_id_carrier_id_occurred_at_idx" ON "integration_failures"("tenant_id", "carrier_id", "occurred_at");

-- CreateIndex
CREATE INDEX "integration_failures_tenant_id_error_code_occurred_at_idx" ON "integration_failures"("tenant_id", "error_code", "occurred_at");

-- CreateIndex
CREATE INDEX "integration_failures_fulfillment_order_id_idx" ON "integration_failures"("fulfillment_order_id");

-- CreateIndex
CREATE INDEX "job_executions_tenant_id_status_started_at_idx" ON "job_executions"("tenant_id", "status", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "job_executions_queue_name_job_id_key" ON "job_executions"("queue_name", "job_id");

-- CreateIndex
CREATE INDEX "notification_templates_tenant_id_key_channel_is_active_idx" ON "notification_templates"("tenant_id", "key", "channel", "is_active");

-- CreateIndex
CREATE INDEX "notification_logs_tenant_id_status_created_at_idx" ON "notification_logs"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "outbox_events_tenant_id_status_available_at_idx" ON "outbox_events"("tenant_id", "status", "available_at");

-- CreateIndex
CREATE INDEX "outbox_events_tenant_id_aggregate_type_aggregate_id_idx" ON "outbox_events"("tenant_id", "aggregate_type", "aggregate_id");

-- AddForeignKey
ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "subscription_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_usage_counters" ADD CONSTRAINT "tenant_usage_counters_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_tokens" ADD CONSTRAINT "user_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_tokens" ADD CONSTRAINT "user_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_settings" ADD CONSTRAINT "tenant_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY ("endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "outbox_events"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_api_keys" ADD CONSTRAINT "tenant_api_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_blackouts" ADD CONSTRAINT "warehouse_blackouts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_blackouts" ADD CONSTRAINT "warehouse_blackouts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_divisions" ADD CONSTRAINT "admin_divisions_parent_code_fkey" FOREIGN KEY ("parent_code") REFERENCES "admin_divisions"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_endpoints" ADD CONSTRAINT "carrier_endpoints_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_services" ADD CONSTRAINT "carrier_services_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_status_mappings" ADD CONSTRAINT "carrier_status_mappings_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_status_mappings" ADD CONSTRAINT "carrier_status_mappings_standard_status_fkey" FOREIGN KEY ("standard_status") REFERENCES "standard_shipment_statuses"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_location_mappings" ADD CONSTRAINT "carrier_location_mappings_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_location_mappings" ADD CONSTRAINT "carrier_location_mappings_division_code_fkey" FOREIGN KEY ("division_code") REFERENCES "admin_divisions"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_blackout_zones" ADD CONSTRAINT "carrier_blackout_zones_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_blackout_zones" ADD CONSTRAINT "carrier_blackout_zones_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_blackout_zones" ADD CONSTRAINT "carrier_blackout_zones_division_code_fkey" FOREIGN KEY ("division_code") REFERENCES "admin_divisions"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_carrier_credentials" ADD CONSTRAINT "tenant_carrier_credentials_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_carrier_credentials" ADD CONSTRAINT "tenant_carrier_credentials_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_carrier_credentials" ADD CONSTRAINT "warehouse_carrier_credentials_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_carrier_credentials" ADD CONSTRAINT "warehouse_carrier_credentials_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warehouse_carrier_credentials" ADD CONSTRAINT "warehouse_carrier_credentials_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "tenant_carrier_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stocks" ADD CONSTRAINT "inventory_stocks_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stocks" ADD CONSTRAINT "inventory_stocks_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_stocks" ADD CONSTRAINT "inventory_stocks_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inventory_transactions_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rules" ADD CONSTRAINT "routing_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rule_versions" ADD CONSTRAINT "routing_rule_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rule_versions" ADD CONSTRAINT "routing_rule_versions_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "routing_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "routing_rule_versions" ADD CONSTRAINT "routing_rule_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_simulation_logs" ADD CONSTRAINT "rule_simulation_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_simulation_logs" ADD CONSTRAINT "rule_simulation_logs_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "routing_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_simulation_logs" ADD CONSTRAINT "rule_simulation_logs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fallback_chains" ADD CONSTRAINT "fallback_chains_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fallback_chain_items" ADD CONSTRAINT "fallback_chain_items_chain_id_fkey" FOREIGN KEY ("chain_id") REFERENCES "fallback_chains"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fallback_chain_items" ADD CONSTRAINT "fallback_chain_items_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fallback_chain_items" ADD CONSTRAINT "fallback_chain_items_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "carrier_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_orders" ADD CONSTRAINT "fulfillment_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_orders" ADD CONSTRAINT "fulfillment_orders_parent_order_id_fkey" FOREIGN KEY ("parent_order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_orders" ADD CONSTRAINT "fulfillment_orders_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fulfillment_order_items" ADD CONSTRAINT "fulfillment_order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_status_history" ADD CONSTRAINT "order_status_history_changed_by_fkey" FOREIGN KEY ("changed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_zones" ADD CONSTRAINT "carrier_zones_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_rate_cards" ADD CONSTRAINT "carrier_rate_cards_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_rate_cards" ADD CONSTRAINT "carrier_rate_cards_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_rate_cards" ADD CONSTRAINT "carrier_rate_cards_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "carrier_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_quotes" ADD CONSTRAINT "rate_quotes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_quotes" ADD CONSTRAINT "rate_quotes_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_quotes" ADD CONSTRAINT "rate_quotes_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_quotes" ADD CONSTRAINT "rate_quotes_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "carrier_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_matched_rule_id_fkey" FOREIGN KEY ("matched_rule_id") REFERENCES "routing_rules"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_selected_carrier_id_fkey" FOREIGN KEY ("selected_carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_selected_service_id_fkey" FOREIGN KEY ("selected_service_id") REFERENCES "carrier_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_decisions" ADD CONSTRAINT "dispatch_decisions_selected_credential_id_fkey" FOREIGN KEY ("selected_credential_id") REFERENCES "tenant_carrier_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch_attempts" ADD CONSTRAINT "dispatch_attempts_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "tenant_carrier_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "carrier_services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_credential_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "tenant_carrier_credentials"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_status_fkey" FOREIGN KEY ("status") REFERENCES "standard_shipment_statuses"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_standard_status_fkey" FOREIGN KEY ("standard_status") REFERENCES "standard_shipment_statuses"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_batches" ADD CONSTRAINT "reconciliation_batches_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_records" ADD CONSTRAINT "reconciliation_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_records" ADD CONSTRAINT "reconciliation_records_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "reconciliation_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_records" ADD CONSTRAINT "reconciliation_records_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "reconciliation_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_match_overrides" ADD CONSTRAINT "reconciliation_match_overrides_matched_by_fkey" FOREIGN KEY ("matched_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_tickets" ADD CONSTRAINT "dispute_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_tickets" ADD CONSTRAINT "dispute_tickets_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_tickets" ADD CONSTRAINT "dispute_tickets_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_ticket_items" ADD CONSTRAINT "dispute_ticket_items_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "dispute_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_ticket_items" ADD CONSTRAINT "dispute_ticket_items_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "reconciliation_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispute_ticket_items" ADD CONSTRAINT "dispute_ticket_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_failures" ADD CONSTRAINT "integration_failures_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_failures" ADD CONSTRAINT "integration_failures_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_failures" ADD CONSTRAINT "integration_failures_fulfillment_order_id_fkey" FOREIGN KEY ("fulfillment_order_id") REFERENCES "fulfillment_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_executions" ADD CONSTRAINT "job_executions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Invariants that Prisma's schema language cannot represent.
CREATE UNIQUE INDEX "tenant_subscriptions_one_active_per_tenant"
ON "tenant_subscriptions" ("tenant_id")
WHERE "status" = 'ACTIVE';

CREATE UNIQUE INDEX "products_tenant_id_sku_active_key"
ON "products" ("tenant_id", "sku")
WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX "tenant_carrier_credentials_active_identity_key"
ON "tenant_carrier_credentials" ("tenant_id", "carrier_id", "environment", "name")
WHERE "deleted_at" IS NULL;

CREATE UNIQUE INDEX "fallback_chains_one_default_per_tenant"
ON "fallback_chains" ("tenant_id")
WHERE "is_default" AND "is_active" AND "deleted_at" IS NULL;

CREATE INDEX "webhook_deliveries_retry_idx"
ON "webhook_deliveries" ("next_attempt_at")
WHERE "status" IN ('PENDING', 'FAILED');

CREATE INDEX "outbox_events_publish_idx"
ON "outbox_events" ("available_at")
WHERE "status" IN ('PENDING', 'FAILED');

ALTER TABLE "subscription_plans"
  ADD CONSTRAINT "subscription_plans_quotas_nonnegative"
  CHECK ("order_quota" >= 0 AND "api_call_quota" >= 0);

ALTER TABLE "tenant_usage_counters"
  ADD CONSTRAINT "tenant_usage_counters_counts_nonnegative"
  CHECK ("order_count" >= 0 AND "api_call_count" >= 0);

ALTER TABLE "tenant_subscriptions"
  ADD CONSTRAINT "tenant_subscriptions_date_range_valid"
  CHECK ("end_date" IS NULL OR "end_date" >= "start_date");

ALTER TABLE "warehouse_blackouts"
  ADD CONSTRAINT "warehouse_blackouts_time_range_valid"
  CHECK ("end_at" > "start_at");

ALTER TABLE "products"
  ADD CONSTRAINT "products_measurements_valid"
  CHECK (
    "weight_g" > 0
    AND "length_cm" > 0
    AND "width_cm" > 0
    AND "height_cm" > 0
    AND "declared_value" >= 0
  ),
  ADD CONSTRAINT "products_dangerous_goods_code_valid"
  CHECK ("is_dangerous_goods" OR "dangerous_goods_code" IS NULL);

ALTER TABLE "carrier_services"
  ADD CONSTRAINT "carrier_services_limits_valid"
  CHECK (
    "volumetric_divisor" > 0
    AND ("max_weight_g" IS NULL OR "max_weight_g" > 0)
    AND ("max_length_cm" IS NULL OR "max_length_cm" > 0)
    AND ("max_width_cm" IS NULL OR "max_width_cm" > 0)
    AND ("max_height_cm" IS NULL OR "max_height_cm" > 0)
    AND ("max_dimension_sum_cm" IS NULL OR "max_dimension_sum_cm" > 0)
  );

ALTER TABLE "carrier_blackout_zones"
  ADD CONSTRAINT "carrier_blackout_zones_time_range_valid"
  CHECK ("start_at" IS NULL OR "end_at" IS NULL OR "end_at" > "start_at");

ALTER TABLE "inventory_stocks"
  ADD CONSTRAINT "inventory_stocks_quantities_valid"
  CHECK (
    "on_hand_qty" >= 0
    AND "reserved_qty" >= 0
    AND "reserved_qty" <= "on_hand_qty"
  );

ALTER TABLE "inventory_reservations"
  ADD CONSTRAINT "inventory_reservations_qty_positive"
  CHECK ("qty" > 0);

ALTER TABLE "inventory_transactions"
  ADD CONSTRAINT "inventory_transactions_snapshots_nonnegative"
  CHECK ("on_hand_after" >= 0 AND "reserved_after" >= 0 AND "reserved_after" <= "on_hand_after");

ALTER TABLE "routing_rules"
  ADD CONSTRAINT "routing_rules_ordering_valid"
  CHECK ("priority" >= 0 AND "current_version" > 0);

ALTER TABLE "routing_rule_versions"
  ADD CONSTRAINT "routing_rule_versions_version_positive"
  CHECK ("version" > 0);

ALTER TABLE "fallback_chain_items"
  ADD CONSTRAINT "fallback_chain_items_position_positive"
  CHECK ("position" > 0);

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_amounts_nonnegative"
  CHECK (
    "declared_value" >= 0
    AND "cod_amount" >= 0
    AND "total_amount" >= 0
    AND "customer_shipping_fee" >= 0
  );

ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_values_valid"
  CHECK ("qty" > 0 AND "unit_price" >= 0);

ALTER TABLE "fulfillment_orders"
  ADD CONSTRAINT "fulfillment_orders_values_valid"
  CHECK ("sequence_no" > 0 AND "cod_amount" >= 0 AND "chargeable_weight_g" > 0);

ALTER TABLE "fulfillment_order_items"
  ADD CONSTRAINT "fulfillment_order_items_qty_positive"
  CHECK ("qty" > 0);

ALTER TABLE "carrier_zones"
  ADD CONSTRAINT "carrier_zones_eta_days_nonnegative"
  CHECK ("eta_days" >= 0);

ALTER TABLE "carrier_rate_cards"
  ADD CONSTRAINT "carrier_rate_cards_values_valid"
  CHECK (
    "base_weight_g" > 0
    AND "base_price" >= 0
    AND "step_weight_g" > 0
    AND "step_price" >= 0
    AND ("max_weight_g" IS NULL OR "max_weight_g" >= "base_weight_g")
    AND ("effective_to" IS NULL OR "effective_to" > "effective_at")
  );

ALTER TABLE "rate_quotes"
  ADD CONSTRAINT "rate_quotes_values_valid"
  CHECK (("quoted_price" IS NULL OR "quoted_price" >= 0) AND "duration_ms" >= 0);

ALTER TABLE "dispatch_attempts"
  ADD CONSTRAINT "dispatch_attempts_values_valid"
  CHECK ("attempt_no" > 0 AND "duration_ms" >= 0);

ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_values_valid"
  CHECK ("chargeable_weight_g" > 0 AND "shipping_fee" >= 0);

ALTER TABLE "reconciliation_batches"
  ADD CONSTRAINT "reconciliation_batches_progress_valid"
  CHECK ("total_rows" >= 0 AND "processed_rows" >= 0 AND "processed_rows" <= "total_rows");

ALTER TABLE "reconciliation_records"
  ADD CONSTRAINT "reconciliation_records_row_number_positive"
  CHECK ("row_number" > 0);

ALTER TABLE "dispute_tickets"
  ADD CONSTRAINT "dispute_tickets_total_difference_nonnegative"
  CHECK ("total_difference" >= 0);

ALTER TABLE "dispute_ticket_items"
  ADD CONSTRAINT "dispute_ticket_items_amounts_nonnegative"
  CHECK (
    ("accepted_amount" IS NULL OR "accepted_amount" >= 0)
    AND ("rejected_amount" IS NULL OR "rejected_amount" >= 0)
  );

ALTER TABLE "webhook_deliveries"
  ADD CONSTRAINT "webhook_deliveries_attempts_nonnegative"
  CHECK ("attempts" >= 0);

ALTER TABLE "notification_logs"
  ADD CONSTRAINT "notification_logs_attempts_nonnegative"
  CHECK ("attempts" >= 0);

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_attempts_nonnegative"
  CHECK ("attempts" >= 0);

-- One active default credential per warehouse, carrier and environment.
CREATE OR REPLACE FUNCTION enforce_warehouse_default_credential()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."is_default" AND NEW."is_active" AND EXISTS (
    SELECT 1
    FROM "warehouse_carrier_credentials" existing
    JOIN "tenant_carrier_credentials" existing_credential
      ON existing_credential."id" = existing."credential_id"
    JOIN "tenant_carrier_credentials" new_credential
      ON new_credential."id" = NEW."credential_id"
    WHERE existing."warehouse_id" = NEW."warehouse_id"
      AND existing."credential_id" <> NEW."credential_id"
      AND existing."is_default"
      AND existing."is_active"
      AND existing_credential."carrier_id" = new_credential."carrier_id"
      AND existing_credential."environment" = new_credential."environment"
  ) THEN
    RAISE EXCEPTION 'A default credential already exists for this warehouse, carrier and environment';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "warehouse_carrier_credentials_default_guard"
BEFORE INSERT OR UPDATE OF "credential_id", "warehouse_id", "is_default", "is_active"
ON "warehouse_carrier_credentials"
FOR EACH ROW
EXECUTE FUNCTION enforce_warehouse_default_credential();
