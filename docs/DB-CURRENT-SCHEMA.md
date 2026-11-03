# Snapshot schema trước ORCA và ảnh hưởng thiết kế

Ngày 02/10/2026. **Snapshot lịch sử trước đợt sửa DB**, giữ tên file để các link phân tích cũ không đứt. Field và số dòng Source bên dưới thuộc HEAD đã ghi; không phải schema 111 models/75 enums trong working tree ngày 03/10/2026. Source mới là `packages/db/prisma/schema.prisma`; bàn giao tại [ORCA-DB-IMPLEMENTATION-HANDOFF.md](ORCA-DB-IMPLEMENTATION-HANDOFF.md). Chưa truy vấn database đang chạy.
BE HEAD `6e9fe95d3a81ab0d2f3b00a8809fd9b00b685996`; SHA-256 schema `96cec56c94bad937d88bd36fd1c6df9b9224b33b68b1b6eb31446303b625103b`.

65 models, 28 enums. Phân loại thiết kế: 26 ảnh hưởng lớn, 22 mở rộng, 17 giữ nền tảng. Mỗi field bên dưới giữ nguyên Prisma type/attributes, kể cả nullable và relation.

## 1. Ảnh hưởng từng model

| Model và bảng                                                    | Mức          | Hướng xử lý                                                                                    |
| ---------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------- |
| `Tenant` / `tenants`                                             | Lớn          | Service/email/contract/payment/debt không thể biểu diễn bằng status ACTIVE/SUSPENDED.          |
| `SubscriptionPlan` / `subscription_plans`                        | Lớn          | Versioned fulfillment plan, storage/warehouse/service allowances.                              |
| `TenantSubscription` / `tenant_subscriptions`                    | Lớn          | Contract và billing-cycle references, scheduled plan changes.                                  |
| `TenantUsageCounter` / `tenant_usage_counters`                   | Mở rộng      | Parent sales order count only, withdrawal excluded; plan cycle basis.                          |
| `User` / `users`                                                 | Mở rộng      | Seller Owner/Staff only; immutable scope and reviewed role cutover.                            |
| `PlatformUser` / `platform_users`                                | Mở rộng      | ORCA staff profile, role/warehouse read path and actor evidence.                               |
| `PlatformUserWarehouse` / `platform_user_warehouses`             | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `PlatformUserRole` / `platform_user_roles`                       | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `UserToken` / `user_tokens`                                      | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `Role` / `roles`                                                 | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `Permission` / `permissions`                                     | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `RolePermission` / `role_permissions`                            | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `UserPermission` / `user_permissions`                            | Mở rộng      | Fixed seller staff policy, no custom effective permission escalation.                          |
| `UserRole` / `user_roles`                                        | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `RefreshToken` / `refresh_tokens`                                | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `TenantSetting` / `tenant_settings`                              | Mở rộng      | Seller COD/notification policy; remove normal warehouse/carrier choice.                        |
| `SystemSetting` / `system_settings`                              | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `WebhookEndpoint` / `webhook_endpoints`                          | Mở rộng      | Seller scoped channel endpoints and signing contract.                                          |
| `WebhookDelivery` / `webhook_deliveries`                         | Mở rộng      | Explicit source event scope/recipient isolation.                                               |
| `TenantApiKey` / `tenant_api_keys`                               | Mở rộng      | Seller Owner provisioning, endpoint scopes, channel state/limits.                              |
| `IntegrationConnection` / `integration_connections`              | Mở rộng      | Seller sales channels only; no carrier credential conflation.                                  |
| `Warehouse` / `warehouses`                                       | Lớn          | Bỏ ownership seller ở target; global warehouse code và new RLS.                                |
| `WarehouseBlackout` / `warehouse_blackouts`                      | Lớn          | Đổi scope theo platform warehouse.                                                             |
| `Product` / `products`                                           | Mở rộng      | Lot/expiry/shelf-life/cost fields; versioned dimension snapshot basis.                         |
| `AdminDivision` / `admin_divisions`                              | Mở rộng      | Province/ward with legacy mappings, district not required current address.                     |
| `Carrier` / `carriers`                                           | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `CarrierEndpoint` / `carrier_endpoints`                          | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `CarrierService` / `carrier_services`                            | Mở rộng      | Volumetric/rounding/eligibility inputs with effective snapshots.                               |
| `StandardShipmentStatus` / `standard_shipment_statuses`          | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `CarrierStatusMapping` / `carrier_status_mappings`               | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `CarrierLocationMapping` / `carrier_location_mappings`           | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `CarrierBlackoutZone` / `carrier_blackout_zones`                 | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `TenantCarrierCredential` / `tenant_carrier_credentials`         | Lớn          | Thay bằng ORCA-owned carrier_accounts; historical references preserved.                        |
| `WarehouseCarrierCredential` / `warehouse_carrier_credentials`   | Lớn          | Thay ownership/linking bằng carrier account warehouse scope.                                   |
| `InventoryStock` / `inventory_stocks`                            | Lớn          | Seller/SKU/lot/bin, quantity invariant, physical/sellable distinction.                         |
| `InventoryReservation` / `inventory_reservations`                | Lớn          | Exact stock/provenance; assignment status, partial pick and expiry.                            |
| `InventoryTransaction` / `inventory_transactions`                | Lớn          | Append-only lot/bin/actor/effect provenance and new movement types.                            |
| `RoutingRule` / `routing_rules`                                  | Lớn          | ORCA ALLOCATION/CARRIER ownership, optional seller-contract exception.                         |
| `RoutingRuleVersion` / `routing_rule_versions`                   | Lớn          | Platform creator and immutable typed versions.                                                 |
| `RuleSimulationLog` / `rule_simulation_logs`                     | Lớn          | Platform actor/action scope and no side effects.                                               |
| `FallbackChain` / `fallback_chains`                              | Lớn          | ORCA routing policy ownership instead of arbitrary tenant config.                              |
| `FallbackChainItem` / `fallback_chain_items`                     | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `Order` / `orders`                                               | Mở rộng      | Validation/hold/backorder, SALES/WITHDRAWAL distinction and split policies.                    |
| `OrderItem` / `order_items`                                      | Mở rộng      | Price/cost/value snapshots and quantity conservation.                                          |
| `FulfillmentOrder` / `fulfillment_orders`                        | Lớn          | Warehouse execution states, packing, stable booking identity.                                  |
| `FulfillmentOrderItem` / `fulfillment_order_items`               | Lớn          | Parent OrderItem reference and exact lot provenance.                                           |
| `OrderStatusHistory` / `order_status_history`                    | Mở rộng      | Typed seller/platform/system actor, reason and reference.                                      |
| `IdempotencyKey` / `idempotency_keys`                            | Mở rộng      | Request hash/current processing state; stable reference beyond cache expiry.                   |
| `CarrierZone` / `carrier_zones`                                  | Giữ nền tảng | Giữ cấu trúc cơ bản; vẫn review RLS, permission, FK và consumer trong scope ORCA.              |
| `CarrierRateCard` / `carrier_rate_cards`                         | Lớn          | Purchase-only effective version/volume tiers; stop seller override ownership.                  |
| `RateQuote` / `rate_quotes`                                      | Mở rộng      | Purchase snapshot/version, actual packed measurements.                                         |
| `DispatchDecision` / `dispatch_decisions`                        | Lớn          | Multiple warehouse/carrier decision snapshots, platform rule/account.                          |
| `DispatchAttempt` / `dispatch_attempts`                          | Lớn          | Durable intent, uncertain outcomes, carrier account and lookup evidence.                       |
| `Shipment` / `shipments`                                         | Lớn          | Historical one-to-many booking, active uniqueness, RETURN direction, purchase/sell separation. |
| `TrackingEvent` / `tracking_events`                              | Mở rộng      | Current child/parent aggregation with lifecycle and dedup evidence.                            |
| `ReconciliationBatch` / `reconciliation_batches`                 | Lớn          | Platform carrier batch many sellers, uploader PlatformUser, locked completed results.          |
| `ReconciliationRecord` / `reconciliation_records`                | Lớn          | Resolved seller per row, richer match semantics and cross-batch posting guard.                 |
| `ReconciliationMatchOverride` / `reconciliation_match_overrides` | Lớn          | Platform accountant actor; never implicit completed financial reposting.                       |
| `DisputeTicket` / `dispute_tickets`                              | Lớn          | Carrier batch/claim context, platform accountant, no seller carrier operation.                 |
| `DisputeTicketItem` / `dispute_ticket_items`                     | Lớn          | Record/claim source typing and immutable resolution evidence.                                  |
| `IntegrationFailure` / `integration_failures`                    | Mở rộng      | Link business exceptions without resolving underlying task by clearing log.                    |
| `JobExecution` / `job_executions`                                | Mở rộng      | New queues/current seller/warehouse action context.                                            |
| `NotificationTemplate` / `notification_templates`                | Mở rộng      | ORCA messages and version, edge independence.                                                  |
| `NotificationLog` / `notification_logs`                          | Mở rộng      | Daily seller/low-stock dedup, masked message payload.                                          |
| `OutboxEvent` / `outbox_events`                                  | Lớn          | Explicit PLATFORM/SELLER event scope, version and warehouse reference.                         |

## 2. Fields và relations hiện tại

Các `@@unique`/`@@index` dưới đây là những gì schema khai báo. Partial indexes, SQL CHECK, RLS và generated column implementation phải đọc migration/SQL riêng; không suy từ việc thiếu trong Prisma rằng DB không có constraint.

### Tenant

Bảng `tenants`. Source `packages/db/prisma/schema.prisma:197`.

| Field                     | Prisma type và attributes                                                             |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `id`                      | `String                        @id @default(uuid()) @db.Uuid`                         |
| `name`                    | `String`                                                                              |
| `slug`                    | `String                        @unique`                                               |
| `status`                  | `TenantStatus                  @default(ACTIVE)`                                      |
| `createdAt`               | `DateTime                      @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`               | `DateTime                      @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`               | `DateTime?                     @map("deleted_at") @db.Timestamptz(6)`                 |
| `suspendedAt`             | `DateTime?                     @map("suspended_at") @db.Timestamptz(6)`               |
| `suspendedBy`             | `String?                       @map("suspended_by")`                                  |
| `suspensionReason`        | `String?                       @map("suspension_reason")`                             |
| `suspensionInternalNote`  | `String?                       @map("suspension_internal_note")`                      |
| `unsuspendedAt`           | `DateTime?                     @map("unsuspended_at") @db.Timestamptz(6)`             |
| `unsuspendedBy`           | `String?                       @map("unsuspended_by")`                                |
| `restorationReason`       | `String?                       @map("restoration_reason")`                            |
| `subscriptions`           | `TenantSubscription[]`                                                                |
| `usageCounters`           | `TenantUsageCounter[]`                                                                |
| `users`                   | `User[]`                                                                              |
| `userTokens`              | `UserToken[]`                                                                         |
| `userRoles`               | `UserRole[]`                                                                          |
| `refreshTokens`           | `RefreshToken[]`                                                                      |
| `settings`                | `TenantSetting[]`                                                                     |
| `webhookEndpoints`        | `WebhookEndpoint[]`                                                                   |
| `webhookDeliveries`       | `WebhookDelivery[]`                                                                   |
| `apiKeys`                 | `TenantApiKey[]`                                                                      |
| `integrationConnections`  | `IntegrationConnection[]`                                                             |
| `warehouses`              | `Warehouse[]`                                                                         |
| `warehouseBlackouts`      | `WarehouseBlackout[]`                                                                 |
| `products`                | `Product[]`                                                                           |
| `carrierBlackoutZones`    | `CarrierBlackoutZone[]`                                                               |
| `carrierCredentials`      | `TenantCarrierCredential[]`                                                           |
| `warehouseCredentials`    | `WarehouseCarrierCredential[]`                                                        |
| `inventoryStocks`         | `InventoryStock[]`                                                                    |
| `inventoryReservations`   | `InventoryReservation[]`                                                              |
| `inventoryTransactions`   | `InventoryTransaction[]`                                                              |
| `routingRules`            | `RoutingRule[]`                                                                       |
| `routingRuleVersions`     | `RoutingRuleVersion[]`                                                                |
| `ruleSimulationLogs`      | `RuleSimulationLog[]`                                                                 |
| `fallbackChains`          | `FallbackChain[]`                                                                     |
| `orders`                  | `Order[]`                                                                             |
| `orderItems`              | `OrderItem[]`                                                                         |
| `fulfillmentOrders`       | `FulfillmentOrder[]`                                                                  |
| `fulfillmentOrderItems`   | `FulfillmentOrderItem[]`                                                              |
| `orderStatusHistory`      | `OrderStatusHistory[]`                                                                |
| `idempotencyKeys`         | `IdempotencyKey[]`                                                                    |
| `carrierRateCards`        | `CarrierRateCard[]`                                                                   |
| `rateQuotes`              | `RateQuote[]`                                                                         |
| `dispatchDecisions`       | `DispatchDecision[]`                                                                  |
| `dispatchAttempts`        | `DispatchAttempt[]`                                                                   |
| `shipments`               | `Shipment[]`                                                                          |
| `trackingEvents`          | `TrackingEvent[]`                                                                     |
| `reconciliationBatches`   | `ReconciliationBatch[]`                                                               |
| `reconciliationRecords`   | `ReconciliationRecord[]`                                                              |
| `reconciliationOverrides` | `ReconciliationMatchOverride[]`                                                       |
| `disputeTickets`          | `DisputeTicket[]`                                                                     |
| `disputeTicketItems`      | `DisputeTicketItem[]`                                                                 |
| `integrationFailures`     | `IntegrationFailure[]`                                                                |
| `jobExecutions`           | `JobExecution[]`                                                                      |
| `notificationTemplates`   | `NotificationTemplate[]`                                                              |
| `notificationLogs`        | `NotificationLog[]`                                                                   |
| `outboxEvents`            | `OutboxEvent[]`                                                                       |
| `UserPermission`          | `UserPermission[]`                                                                    |

```prisma
@@map("tenants")
```

### SubscriptionPlan

Bảng `subscription_plans`. Source `packages/db/prisma/schema.prisma:263`.

| Field           | Prisma type và attributes                                                    |
| --------------- | ---------------------------------------------------------------------------- |
| `id`            | `String               @id @default(uuid()) @db.Uuid`                         |
| `code`          | `String               @unique`                                               |
| `name`          | `String`                                                                     |
| `orderQuota`    | `Int                  @map("order_quota")`                                   |
| `apiCallQuota`  | `Int                  @map("api_call_quota")`                                |
| `createdAt`     | `DateTime             @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`     | `DateTime             @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`     | `DateTime?            @map("deleted_at") @db.Timestamptz(6)`                 |
| `subscriptions` | `TenantSubscription[]`                                                       |

```prisma
@@map("subscription_plans")
```

### TenantSubscription

Bảng `tenant_subscriptions`. Source `packages/db/prisma/schema.prisma:277`.

| Field       | Prisma type và attributes                                                  |
| ----------- | -------------------------------------------------------------------------- |
| `id`        | `String             @id @default(uuid()) @db.Uuid`                         |
| `tenantId`  | `String             @map("tenant_id") @db.Uuid`                            |
| `planId`    | `String             @map("plan_id") @db.Uuid`                              |
| `status`    | `SubscriptionStatus`                                                       |
| `startDate` | `DateTime           @map("start_date") @db.Date`                           |
| `endDate`   | `DateTime?          @map("end_date") @db.Date`                             |
| `createdAt` | `DateTime           @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime           @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`    | `Tenant             @relation(fields: [tenantId], references: [id])`       |
| `plan`      | `SubscriptionPlan   @relation(fields: [planId], references: [id])`         |

```prisma
@@index([tenantId, status])
@@index([planId])
@@map("tenant_subscriptions")
```

### TenantUsageCounter

Bảng `tenant_usage_counters`. Source `packages/db/prisma/schema.prisma:294`.

| Field          | Prisma type và attributes                                        |
| -------------- | ---------------------------------------------------------------- |
| `id`           | `String   @id @default(uuid()) @db.Uuid`                         |
| `tenantId`     | `String   @map("tenant_id") @db.Uuid`                            |
| `period`       | `String`                                                         |
| `orderCount`   | `Int      @default(0) @map("order_count")`                       |
| `apiCallCount` | `Int      @default(0) @map("api_call_count")`                    |
| `createdAt`    | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`    | `DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`       | `Tenant   @relation(fields: [tenantId], references: [id])`       |

```prisma
@@unique([tenantId, period])
@@map("tenant_usage_counters")
```

### User

Bảng `users`. Source `packages/db/prisma/schema.prisma:308`.

| Field                     | Prisma type và attributes                                                             |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `id`                      | `String                        @id @default(uuid()) @db.Uuid`                         |
| `tenantId`                | `String                        @map("tenant_id") @db.Uuid`                            |
| `email`                   | `String`                                                                              |
| `passwordHash`            | `String                        @map("password_hash")`                                 |
| `fullName`                | `String                        @map("full_name")`                                     |
| `phone`                   | `String?`                                                                             |
| `avatarUrl`               | `String?                       @map("avatar_url")`                                    |
| `status`                  | `UserStatus                    @default(ACTIVE)`                                      |
| `emailVerifiedAt`         | `DateTime?                     @map("email_verified_at") @db.Timestamptz(6)`          |
| `lastLoginAt`             | `DateTime?                     @map("last_login_at") @db.Timestamptz(6)`              |
| `createdAt`               | `DateTime                      @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`               | `DateTime                      @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`               | `DateTime?                     @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`                  | `Tenant                        @relation(fields: [tenantId], references: [id])`       |
| `tokens`                  | `UserToken[]`                                                                         |
| `roles`                   | `UserRole[]`                                                                          |
| `refreshTokens`           | `RefreshToken[]`                                                                      |
| `ruleVersions`            | `RoutingRuleVersion[]          @relation("RuleVersionCreator")`                       |
| `simulationLogs`          | `RuleSimulationLog[]           @relation("SimulationCreator")`                        |
| `statusChanges`           | `OrderStatusHistory[]          @relation("OrderStatusChanger")`                       |
| `uploadedBatches`         | `ReconciliationBatch[]         @relation("BatchUploader")`                            |
| `reconciliationOverrides` | `ReconciliationMatchOverride[] @relation("OverrideMatcher")`                          |
| `createdDisputes`         | `DisputeTicket[]               @relation("DisputeCreator")`                           |
| `UserPermission`          | `UserPermission[]`                                                                    |

```prisma
@@index([tenantId, status])
@@map("users")
```

### PlatformUser

Bảng `platform_users`. Source `packages/db/prisma/schema.prisma:338`.

| Field                      | Prisma type và attributes                                              |
| -------------------------- | ---------------------------------------------------------------------- |
| `id`                       | `String     @id @default(uuid()) @db.Uuid`                             |
| `email`                    | `String     @unique`                                                   |
| `passwordHash`             | `String     @map("password_hash")`                                     |
| `fullName`                 | `String     @map("full_name")`                                         |
| `status`                   | `UserStatus @default(ACTIVE)`                                          |
| `createdAt`                | `DateTime   @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`                | `DateTime   @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `deletedAt`                | `DateTime?  @map("deleted_at") @db.Timestamptz(6)`                     |
| `refreshTokens`            | `RefreshToken[]`                                                       |
| `tokens`                   | `UserToken[]`                                                          |
| `warehouseAssignments`     | `PlatformUserWarehouse[] @relation("PlatformUserWarehouseAssignee")`   |
| `warehouseAssignmentsMade` | `PlatformUserWarehouse[] @relation("PlatformUserWarehouseAssignedBy")` |
| `roleGrants`               | `PlatformUserRole[]      @relation("PlatformUserRoleAssignee")`        |
| `roleGrantsMade`           | `PlatformUserRole[]      @relation("PlatformUserRoleAssignedBy")`      |

```prisma
@@map("platform_users")
```

### PlatformUserWarehouse

Bảng `platform_user_warehouses`. Source `packages/db/prisma/schema.prisma:362`.

| Field            | Prisma type và attributes                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| `id`             | `String    @id @default(uuid()) @db.Uuid`                                                              |
| `platformUserId` | `String    @map("platform_user_id") @db.Uuid`                                                          |
| `warehouseId`    | `String    @map("warehouse_id") @db.Uuid`                                                              |
| `assignedAt`     | `DateTime  @default(now()) @map("assigned_at") @db.Timestamptz(6)`                                     |
| `assignedBy`     | `String?   @map("assigned_by") @db.Uuid`                                                               |
| `revokedAt`      | `DateTime? @map("revoked_at") @db.Timestamptz(6)`                                                      |
| `createdAt`      | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)`                                      |
| `updatedAt`      | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`                                           |
| `platformUser`   | `PlatformUser  @relation("PlatformUserWarehouseAssignee", fields: [platformUserId], references: [id])` |
| `assignedByUser` | `PlatformUser? @relation("PlatformUserWarehouseAssignedBy", fields: [assignedBy], references: [id])`   |
| `warehouse`      | `Warehouse     @relation(fields: [warehouseId], references: [id])`                                     |

```prisma
@@index([platformUserId, revokedAt])
@@index([warehouseId, revokedAt])
@@map("platform_user_warehouses")
```

### PlatformUserRole

Bảng `platform_user_roles`. Source `packages/db/prisma/schema.prisma:388`.

| Field            | Prisma type và attributes                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `id`             | `String    @id @default(uuid()) @db.Uuid`                                                         |
| `platformUserId` | `String    @map("platform_user_id") @db.Uuid`                                                     |
| `roleId`         | `String    @map("role_id") @db.Uuid`                                                              |
| `assignedAt`     | `DateTime  @default(now()) @map("assigned_at") @db.Timestamptz(6)`                                |
| `assignedBy`     | `String?   @map("assigned_by") @db.Uuid`                                                          |
| `revokedAt`      | `DateTime? @map("revoked_at") @db.Timestamptz(6)`                                                 |
| `createdAt`      | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)`                                 |
| `updatedAt`      | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`                                      |
| `platformUser`   | `PlatformUser  @relation("PlatformUserRoleAssignee", fields: [platformUserId], references: [id])` |
| `assignedByUser` | `PlatformUser? @relation("PlatformUserRoleAssignedBy", fields: [assignedBy], references: [id])`   |
| `role`           | `Role          @relation(fields: [roleId], references: [id])`                                     |

```prisma
@@index([platformUserId, revokedAt])
@@index([roleId, revokedAt])
@@map("platform_user_roles")
```

### UserToken

Bảng `user_tokens`. Source `packages/db/prisma/schema.prisma:411`.

| Field            | Prisma type và attributes                                             |
| ---------------- | --------------------------------------------------------------------- |
| `id`             | `String        @id @default(uuid()) @db.Uuid`                         |
| `userId`         | `String?       @map("user_id") @db.Uuid`                              |
| `tenantId`       | `String?       @map("tenant_id") @db.Uuid`                            |
| `type`           | `UserTokenType`                                                       |
| `tokenHash`      | `String        @unique @map("token_hash")`                            |
| `expiresAt`      | `DateTime      @map("expires_at") @db.Timestamptz(6)`                 |
| `usedAt`         | `DateTime?     @map("used_at") @db.Timestamptz(6)`                    |
| `rawToken`       | `String?       @map("raw_token")`                                     |
| `createdAt`      | `DateTime      @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`      | `DateTime      @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `user`           | `User?         @relation(fields: [userId], references: [id])`         |
| `tenant`         | `Tenant?       @relation(fields: [tenantId], references: [id])`       |
| `platformUserId` | `String?       @map("platform_user_id") @db.Uuid`                     |
| `platformUser`   | `PlatformUser? @relation(fields: [platformUserId], references: [id])` |

```prisma
@@index([tenantId, userId, type])
@@index([platformUserId])
@@map("user_tokens")
```

### Role

Bảng `roles`. Source `packages/db/prisma/schema.prisma:434`.

| Field               | Prisma type và attributes                                                  |
| ------------------- | -------------------------------------------------------------------------- |
| `id`                | `String             @id @default(uuid()) @db.Uuid`                         |
| `code`              | `String             @unique`                                               |
| `name`              | `String`                                                                   |
| `description`       | `String?`                                                                  |
| `createdAt`         | `DateTime           @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`         | `DateTime           @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`         | `DateTime?          @map("deleted_at") @db.Timestamptz(6)`                 |
| `permissions`       | `RolePermission[]`                                                         |
| `users`             | `UserRole[]`                                                               |
| `platformUserRoles` | `PlatformUserRole[]`                                                       |

```prisma
@@map("roles")
```

### Permission

Bảng `permissions`. Source `packages/db/prisma/schema.prisma:449`.

| Field             | Prisma type và attributes                                                |
| ----------------- | ------------------------------------------------------------------------ |
| `id`              | `String           @id @default(uuid()) @db.Uuid`                         |
| `code`            | `String           @unique`                                               |
| `description`     | `String?`                                                                |
| `createdAt`       | `DateTime         @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`       | `DateTime         @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`       | `DateTime?        @map("deleted_at") @db.Timestamptz(6)`                 |
| `roles`           | `RolePermission[]`                                                       |
| `userPermissions` | `UserPermission[]`                                                       |

```prisma
@@map("permissions")
```

### RolePermission

Bảng `role_permissions`. Source `packages/db/prisma/schema.prisma:462`.

| Field          | Prisma type và attributes                                          |
| -------------- | ------------------------------------------------------------------ |
| `roleId`       | `String     @map("role_id") @db.Uuid`                              |
| `permissionId` | `String     @map("permission_id") @db.Uuid`                        |
| `createdAt`    | `DateTime   @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`    | `DateTime   @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `role`         | `Role       @relation(fields: [roleId], references: [id])`         |
| `permission`   | `Permission @relation(fields: [permissionId], references: [id])`   |

```prisma
@@id([roleId, permissionId])
@@index([permissionId])
@@map("role_permissions")
```

### UserPermission

Bảng `user_permissions`. Source `packages/db/prisma/schema.prisma:475`.

| Field          | Prisma type và attributes                                        |
| -------------- | ---------------------------------------------------------------- |
| `userId`       | `String   @map("user_id") @db.Uuid`                              |
| `permissionId` | `String   @map("permission_id") @db.Uuid`                        |
| `tenantId`     | `String   @map("tenant_id") @db.Uuid`                            |
| `createdAt`    | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `user`         | `User       @relation(fields: [userId], references: [id])`       |
| `permission`   | `Permission @relation(fields: [permissionId], references: [id])` |
| `tenant`       | `Tenant     @relation(fields: [tenantId], references: [id])`     |

```prisma
@@id([userId, permissionId])
@@index([tenantId, userId])
@@index([permissionId])
@@map("user_permissions")
```

### UserRole

Bảng `user_roles`. Source `packages/db/prisma/schema.prisma:491`.

| Field       | Prisma type và attributes                                        |
| ----------- | ---------------------------------------------------------------- |
| `userId`    | `String   @map("user_id") @db.Uuid`                              |
| `roleId`    | `String   @map("role_id") @db.Uuid`                              |
| `tenantId`  | `String   @map("tenant_id") @db.Uuid`                            |
| `createdAt` | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `user`      | `User     @relation(fields: [userId], references: [id])`         |
| `role`      | `Role     @relation(fields: [roleId], references: [id])`         |
| `tenant`    | `Tenant   @relation(fields: [tenantId], references: [id])`       |

```prisma
@@id([userId, roleId])
@@index([tenantId, userId])
@@index([roleId])
@@map("user_roles")
```

### RefreshToken

Bảng `refresh_tokens`. Source `packages/db/prisma/schema.prisma:507`.

| Field             | Prisma type và attributes                                             |
| ----------------- | --------------------------------------------------------------------- |
| `id`              | `String    @id @default(uuid()) @db.Uuid`                             |
| `userId`          | `String?   @map("user_id") @db.Uuid`                                  |
| `tenantId`        | `String?   @map("tenant_id") @db.Uuid`                                |
| `tokenHash`       | `String    @unique @map("token_hash")`                                |
| `expiresAt`       | `DateTime  @map("expires_at") @db.Timestamptz(6)`                     |
| `revokedAt`       | `DateTime? @map("revoked_at") @db.Timestamptz(6)`                     |
| `createdAt`       | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`       | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `user`            | `User?     @relation(fields: [userId], references: [id])`             |
| `tenant`          | `Tenant?   @relation(fields: [tenantId], references: [id])`           |
| `platformUserId`  | `String?       @map("platform_user_id") @db.Uuid`                     |
| `platformUser`    | `PlatformUser? @relation(fields: [platformUserId], references: [id])` |
| `rememberSession` | `Boolean       @default(false) @map("remember_session")`              |

```prisma
@@index([platformUserId])
@@index([tenantId, userId])
@@map("refresh_tokens")
```

### TenantSetting

Bảng `tenant_settings`. Source `packages/db/prisma/schema.prisma:528`.

| Field       | Prisma type và attributes                                         |
| ----------- | ----------------------------------------------------------------- |
| `id`        | `String    @id @default(uuid()) @db.Uuid`                         |
| `tenantId`  | `String    @map("tenant_id") @db.Uuid`                            |
| `key`       | `String`                                                          |
| `value`     | `String`                                                          |
| `createdAt` | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt` | `DateTime? @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`    | `Tenant    @relation(fields: [tenantId], references: [id])`       |

```prisma
@@unique([tenantId, key])
@@map("tenant_settings")
```

### SystemSetting

Bảng `system_settings`. Source `packages/db/prisma/schema.prisma:542`.

| Field       | Prisma type và attributes                                        |
| ----------- | ---------------------------------------------------------------- |
| `key`       | `String   @id`                                                   |
| `value`     | `String`                                                         |
| `createdAt` | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)`      |

```prisma
@@map("system_settings")
```

### WebhookEndpoint

Bảng `webhook_endpoints`. Source `packages/db/prisma/schema.prisma:551`.

| Field             | Prisma type và attributes                                                     |
| ----------------- | ----------------------------------------------------------------------------- |
| `id`              | `String                @id @default(uuid()) @db.Uuid`                         |
| `tenantId`        | `String                @map("tenant_id") @db.Uuid`                            |
| `url`             | `String`                                                                      |
| `secret`          | `String`                                                                      |
| `eventTypes`      | `String[]              @map("event_types")`                                   |
| `isActive`        | `Boolean               @default(true) @map("is_active")`                      |
| `status`          | `WebhookEndpointStatus @default(UNVERIFIED)`                                  |
| `lastPingAt`      | `DateTime?             @map("last_ping_at") @db.Timestamptz(6)`               |
| `lastPingMessage` | `String?               @map("last_ping_message")`                             |
| `createdAt`       | `DateTime              @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`       | `DateTime              @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`       | `DateTime?             @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`          | `Tenant                @relation(fields: [tenantId], references: [id])`       |
| `deliveries`      | `WebhookDelivery[]`                                                           |

```prisma
@@index([tenantId, isActive])
@@index([tenantId, status])
@@map("webhook_endpoints")
```

### WebhookDelivery

Bảng `webhook_deliveries`. Source `packages/db/prisma/schema.prisma:572`.

| Field           | Prisma type và attributes                                                     |
| --------------- | ----------------------------------------------------------------------------- |
| `id`            | `String                @id @default(uuid()) @db.Uuid`                         |
| `tenantId`      | `String                @map("tenant_id") @db.Uuid`                            |
| `endpointId`    | `String                @map("endpoint_id") @db.Uuid`                          |
| `eventId`       | `String                @map("event_id") @db.Uuid`                             |
| `status`        | `WebhookDeliveryStatus @default(PENDING)`                                     |
| `attempts`      | `Int                   @default(0)`                                           |
| `responseCode`  | `Int?                  @map("response_code")`                                 |
| `lastError`     | `String?               @map("last_error")`                                    |
| `nextAttemptAt` | `DateTime?             @map("next_attempt_at") @db.Timestamptz(6)`            |
| `createdAt`     | `DateTime              @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`     | `DateTime              @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`        | `Tenant                @relation(fields: [tenantId], references: [id])`       |
| `endpoint`      | `WebhookEndpoint       @relation(fields: [endpointId], references: [id])`     |
| `event`         | `OutboxEvent           @relation(fields: [eventId], references: [id])`        |

```prisma
@@index([tenantId, status, nextAttemptAt])
@@index([endpointId])
@@index([eventId])
@@map("webhook_deliveries")
```

### TenantApiKey

Bảng `tenant_api_keys`. Source `packages/db/prisma/schema.prisma:594`.

| Field        | Prisma type và attributes                                            |
| ------------ | -------------------------------------------------------------------- |
| `id`         | `String       @id @default(uuid()) @db.Uuid`                         |
| `tenantId`   | `String       @map("tenant_id") @db.Uuid`                            |
| `name`       | `String`                                                             |
| `keyPrefix`  | `String       @unique @map("key_prefix")`                            |
| `keyHash`    | `String       @map("key_hash")`                                      |
| `scopes`     | `String[]`                                                           |
| `status`     | `ApiKeyStatus @default(ACTIVE)`                                      |
| `expiresAt`  | `DateTime?    @map("expires_at") @db.Timestamptz(6)`                 |
| `lastUsedAt` | `DateTime?    @map("last_used_at") @db.Timestamptz(6)`               |
| `revokedAt`  | `DateTime?    @map("revoked_at") @db.Timestamptz(6)`                 |
| `createdAt`  | `DateTime     @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`  | `DateTime     @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`  | `DateTime?    @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`     | `Tenant       @relation(fields: [tenantId], references: [id])`       |

```prisma
@@index([tenantId, status])
@@map("tenant_api_keys")
```

### IntegrationConnection

Bảng `integration_connections`. Source `packages/db/prisma/schema.prisma:614`.

| Field                  | Prisma type và attributes                                                           |
| ---------------------- | ----------------------------------------------------------------------------------- |
| `id`                   | `String                      @id @default(uuid()) @db.Uuid`                         |
| `tenantId`             | `String                      @map("tenant_id") @db.Uuid`                            |
| `provider`             | `String`                                                                            |
| `name`                 | `String`                                                                            |
| `environment`          | `DeploymentEnvironment`                                                             |
| `authType`             | `IntegrationAuthType         @map("auth_type")`                                     |
| `encryptedCredentials` | `Json                        @map("encrypted_credentials") @db.JsonB`               |
| `accessTokenExpiresAt` | `DateTime?                   @map("access_token_expires_at") @db.Timestamptz(6)`    |
| `status`               | `IntegrationConnectionStatus @default(UNVERIFIED)`                                  |
| `lastSyncAt`           | `DateTime?                   @map("last_sync_at") @db.Timestamptz(6)`               |
| `lastError`            | `String?                     @map("last_error")`                                    |
| `createdAt`            | `DateTime                    @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`            | `DateTime                    @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`            | `DateTime?                   @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`               | `Tenant                      @relation(fields: [tenantId], references: [id])`       |

```prisma
@@index([tenantId, provider, status])
@@map("integration_connections")
```

### Warehouse

Bảng `warehouses`. Source `packages/db/prisma/schema.prisma:635`.

| Field                   | Prisma type và attributes                                                            |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `id`                    | `String                       @id @default(uuid()) @db.Uuid`                         |
| `tenantId`              | `String                       @map("tenant_id") @db.Uuid`                            |
| `code`                  | `String`                                                                             |
| `name`                  | `String`                                                                             |
| `address`               | `String`                                                                             |
| `provinceCode`          | `String                       @map("province_code")`                                 |
| `districtCode`          | `String                       @map("district_code")`                                 |
| `wardCode`              | `String                       @map("ward_code")`                                     |
| `latitude`              | `Float`                                                                              |
| `longitude`             | `Float`                                                                              |
| `dailyCapacity`         | `Int                          @map("daily_capacity")`                                |
| `priority`              | `Int                          @default(0)`                                           |
| `status`                | `WarehouseStatus              @default(ACTIVE)`                                      |
| `contactName`           | `String?                      @map("contact_name")`                                  |
| `contactPhone`          | `String?                      @map("contact_phone")`                                 |
| `contactEmail`          | `String?                      @map("contact_email")`                                 |
| `createdAt`             | `DateTime                     @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`             | `DateTime                     @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`             | `DateTime?                    @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`                | `Tenant                       @relation(fields: [tenantId], references: [id])`       |
| `blackouts`             | `WarehouseBlackout[]`                                                                |
| `credentials`           | `WarehouseCarrierCredential[]`                                                       |
| `inventoryStocks`       | `InventoryStock[]`                                                                   |
| `inventoryReservations` | `InventoryReservation[]`                                                             |
| `inventoryTransactions` | `InventoryTransaction[]`                                                             |
| `fulfillmentOrders`     | `FulfillmentOrder[]`                                                                 |
| `platformAssignments`   | `PlatformUserWarehouse[]`                                                            |

```prisma
@@unique([tenantId, code])
@@index([tenantId, status, priority])
@@map("warehouses")
```

### WarehouseBlackout

Bảng `warehouse_blackouts`. Source `packages/db/prisma/schema.prisma:669`.

| Field         | Prisma type và attributes                                         |
| ------------- | ----------------------------------------------------------------- |
| `id`          | `String    @id @default(uuid()) @db.Uuid`                         |
| `tenantId`    | `String    @map("tenant_id") @db.Uuid`                            |
| `warehouseId` | `String    @map("warehouse_id") @db.Uuid`                         |
| `startAt`     | `DateTime  @map("start_at") @db.Timestamptz(6)`                   |
| `endAt`       | `DateTime  @map("end_at") @db.Timestamptz(6)`                     |
| `reason`      | `String`                                                          |
| `createdAt`   | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`   | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`      | `Tenant    @relation(fields: [tenantId], references: [id])`       |
| `warehouse`   | `Warehouse @relation(fields: [warehouseId], references: [id])`    |

```prisma
@@index([tenantId, warehouseId, startAt, endAt])
@@map("warehouse_blackouts")
```

### Product

Bảng `products`. Source `packages/db/prisma/schema.prisma:685`.

| Field                   | Prisma type và attributes                                                      |
| ----------------------- | ------------------------------------------------------------------------------ |
| `id`                    | `String                 @id @default(uuid()) @db.Uuid`                         |
| `tenantId`              | `String                 @map("tenant_id") @db.Uuid`                            |
| `sku`                   | `String`                                                                       |
| `name`                  | `String`                                                                       |
| `weightG`               | `Int                    @map("weight_g")`                                      |
| `lengthCm`              | `Decimal                @map("length_cm") @db.Decimal(8, 2)`                   |
| `widthCm`               | `Decimal                @map("width_cm") @db.Decimal(8, 2)`                    |
| `heightCm`              | `Decimal                @map("height_cm") @db.Decimal(8, 2)`                   |
| `declaredValue`         | `Decimal                @map("declared_value") @db.Decimal(14, 2)`             |
| `isFragile`             | `Boolean                @default(false) @map("is_fragile")`                    |
| `containsLiquid`        | `Boolean                @default(false) @map("contains_liquid")`               |
| `containsBattery`       | `Boolean                @default(false) @map("contains_battery")`              |
| `isMagnetic`            | `Boolean                @default(false) @map("is_magnetic")`                   |
| `isDangerousGoods`      | `Boolean                @default(false) @map("is_dangerous_goods")`            |
| `dangerousGoodsCode`    | `String?                @map("dangerous_goods_code")`                          |
| `isActive`              | `Boolean                @default(true) @map("is_active")`                      |
| `createdAt`             | `DateTime               @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`             | `DateTime               @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`             | `DateTime?              @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`                | `Tenant                 @relation(fields: [tenantId], references: [id])`       |
| `inventoryStocks`       | `InventoryStock[]`                                                             |
| `inventoryReservations` | `InventoryReservation[]`                                                       |
| `inventoryTransactions` | `InventoryTransaction[]`                                                       |
| `orderItems`            | `OrderItem[]`                                                                  |
| `fulfillmentItems`      | `FulfillmentOrderItem[]`                                                       |

```prisma
@@index([tenantId, sku])
@@index([tenantId, isActive])
@@map("products")
```

### AdminDivision

Bảng `admin_divisions`. Source `packages/db/prisma/schema.prisma:717`.

| Field              | Prisma type và attributes                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `code`             | `String                   @id`                                                                 |
| `type`             | `AdminDivisionType`                                                                            |
| `parentCode`       | `String?                  @map("parent_code")`                                                 |
| `name`             | `String`                                                                                       |
| `nameNormalized`   | `String                   @map("name_normalized")`                                             |
| `createdAt`        | `DateTime                 @default(now()) @map("created_at") @db.Timestamptz(6)`               |
| `updatedAt`        | `DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(6)`                    |
| `parent`           | `AdminDivision?           @relation("DivisionTree", fields: [parentCode], references: [code])` |
| `children`         | `AdminDivision[]          @relation("DivisionTree")`                                           |
| `locationMappings` | `CarrierLocationMapping[]`                                                                     |
| `blackoutZones`    | `CarrierBlackoutZone[]`                                                                        |

```prisma
@@index([parentCode])
@@index([type, nameNormalized])
@@map("admin_divisions")
```

### Carrier

Bảng `carriers`. Source `packages/db/prisma/schema.prisma:735`.

| Field                   | Prisma type và attributes                                                         |
| ----------------------- | --------------------------------------------------------------------------------- |
| `id`                    | `String                    @id @default(uuid()) @db.Uuid`                         |
| `code`                  | `String                    @unique`                                               |
| `name`                  | `String`                                                                          |
| `logoUrl`               | `String?                   @map("logo_url")`                                      |
| `isActive`              | `Boolean                   @default(true) @map("is_active")`                      |
| `createdAt`             | `DateTime                  @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`             | `DateTime                  @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`             | `DateTime?                 @map("deleted_at") @db.Timestamptz(6)`                 |
| `endpoints`             | `CarrierEndpoint[]`                                                               |
| `services`              | `CarrierService[]`                                                                |
| `statusMappings`        | `CarrierStatusMapping[]`                                                          |
| `locationMappings`      | `CarrierLocationMapping[]`                                                        |
| `blackoutZones`         | `CarrierBlackoutZone[]`                                                           |
| `credentials`           | `TenantCarrierCredential[]`                                                       |
| `fallbackItems`         | `FallbackChainItem[]`                                                             |
| `zones`                 | `CarrierZone[]`                                                                   |
| `rateCards`             | `CarrierRateCard[]`                                                               |
| `rateQuotes`            | `RateQuote[]`                                                                     |
| `dispatchDecisions`     | `DispatchDecision[]`                                                              |
| `dispatchAttempts`      | `DispatchAttempt[]`                                                               |
| `shipments`             | `Shipment[]`                                                                      |
| `reconciliationBatches` | `ReconciliationBatch[]`                                                           |
| `disputeTickets`        | `DisputeTicket[]`                                                                 |
| `integrationFailures`   | `IntegrationFailure[]`                                                            |

```prisma
@@map("carriers")
```

### CarrierEndpoint

Bảng `carrier_endpoints`. Source `packages/db/prisma/schema.prisma:764`.

| Field         | Prisma type và attributes                                                     |
| ------------- | ----------------------------------------------------------------------------- |
| `id`          | `String                @id @default(uuid()) @db.Uuid`                         |
| `carrierId`   | `String                @map("carrier_id") @db.Uuid`                           |
| `environment` | `DeploymentEnvironment`                                                       |
| `baseUrl`     | `String                @map("base_url")`                                      |
| `apiVersion`  | `String?               @map("api_version")`                                   |
| `isActive`    | `Boolean               @default(true) @map("is_active")`                      |
| `createdAt`   | `DateTime              @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`   | `DateTime              @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`   | `DateTime?             @map("deleted_at") @db.Timestamptz(6)`                 |
| `carrier`     | `Carrier               @relation(fields: [carrierId], references: [id])`      |

```prisma
@@unique([carrierId, environment, apiVersion])
@@index([carrierId, environment, isActive])
@@map("carrier_endpoints")
```

### CarrierService

Bảng `carrier_services`. Source `packages/db/prisma/schema.prisma:781`.

| Field               | Prisma type và attributes                                                   |
| ------------------- | --------------------------------------------------------------------------- |
| `id`                | `String              @id @default(uuid()) @db.Uuid`                         |
| `carrierId`         | `String              @map("carrier_id") @db.Uuid`                           |
| `code`              | `String`                                                                    |
| `name`              | `String`                                                                    |
| `transportMode`     | `TransportMode       @map("transport_mode")`                                |
| `volumetricDivisor` | `Int                 @map("volumetric_divisor")`                            |
| `maxWeightG`        | `Int?                @map("max_weight_g")`                                  |
| `maxLengthCm`       | `Decimal?            @map("max_length_cm") @db.Decimal(8, 2)`               |
| `maxWidthCm`        | `Decimal?            @map("max_width_cm") @db.Decimal(8, 2)`                |
| `maxHeightCm`       | `Decimal?            @map("max_height_cm") @db.Decimal(8, 2)`               |
| `maxDimensionSumCm` | `Decimal?            @map("max_dimension_sum_cm") @db.Decimal(8, 2)`        |
| `isActive`          | `Boolean             @default(true) @map("is_active")`                      |
| `createdAt`         | `DateTime            @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`         | `DateTime            @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`         | `DateTime?           @map("deleted_at") @db.Timestamptz(6)`                 |
| `carrier`           | `Carrier             @relation(fields: [carrierId], references: [id])`      |
| `fallbackItems`     | `FallbackChainItem[]`                                                       |
| `rateCards`         | `CarrierRateCard[]`                                                         |
| `rateQuotes`        | `RateQuote[]`                                                               |
| `dispatchDecisions` | `DispatchDecision[]`                                                        |
| `shipments`         | `Shipment[]`                                                                |

```prisma
@@unique([carrierId, code])
@@index([carrierId, isActive])
@@map("carrier_services")
```

### StandardShipmentStatus

Bảng `standard_shipment_statuses`. Source `packages/db/prisma/schema.prisma:809`.

| Field                    | Prisma type và attributes                                                      |
| ------------------------ | ------------------------------------------------------------------------------ |
| `code`                   | `String                 @id`                                                   |
| `name`                   | `String`                                                                       |
| `isTerminal`             | `Boolean                @default(false) @map("is_terminal")`                   |
| `triggersReconciliation` | `Boolean                @default(false) @map("triggers_reconciliation")`       |
| `createdAt`              | `DateTime               @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`              | `DateTime               @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `carrierMappings`        | `CarrierStatusMapping[]`                                                       |
| `shipments`              | `Shipment[]`                                                                   |
| `trackingEvents`         | `TrackingEvent[]`                                                              |

```prisma
@@map("standard_shipment_statuses")
```

### CarrierStatusMapping

Bảng `carrier_status_mappings`. Source `packages/db/prisma/schema.prisma:823`.

| Field            | Prisma type và attributes                                                        |
| ---------------- | -------------------------------------------------------------------------------- |
| `id`             | `String                 @id @default(uuid()) @db.Uuid`                           |
| `carrierId`      | `String                 @map("carrier_id") @db.Uuid`                             |
| `carrierCode`    | `String                 @map("carrier_code")`                                    |
| `standardStatus` | `String                 @map("standard_status")`                                 |
| `createdAt`      | `DateTime               @default(now()) @map("created_at") @db.Timestamptz(6)`   |
| `updatedAt`      | `DateTime               @updatedAt @map("updated_at") @db.Timestamptz(6)`        |
| `carrier`        | `Carrier                @relation(fields: [carrierId], references: [id])`        |
| `standard`       | `StandardShipmentStatus @relation(fields: [standardStatus], references: [code])` |

```prisma
@@unique([carrierId, carrierCode])
@@index([standardStatus])
@@map("carrier_status_mappings")
```

### CarrierLocationMapping

Bảng `carrier_location_mappings`. Source `packages/db/prisma/schema.prisma:838`.

| Field                 | Prisma type và attributes                                             |
| --------------------- | --------------------------------------------------------------------- |
| `id`                  | `String        @id @default(uuid()) @db.Uuid`                         |
| `carrierId`           | `String        @map("carrier_id") @db.Uuid`                           |
| `divisionCode`        | `String        @map("division_code")`                                 |
| `carrierLocationCode` | `String        @map("carrier_location_code")`                         |
| `createdAt`           | `DateTime      @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`           | `DateTime      @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `carrier`             | `Carrier       @relation(fields: [carrierId], references: [id])`      |
| `division`            | `AdminDivision @relation(fields: [divisionCode], references: [code])` |

```prisma
@@unique([carrierId, divisionCode])
@@map("carrier_location_mappings")
```

### CarrierBlackoutZone

Bảng `carrier_blackout_zones`. Source `packages/db/prisma/schema.prisma:852`.

| Field          | Prisma type và attributes                                             |
| -------------- | --------------------------------------------------------------------- |
| `id`           | `String        @id @default(uuid()) @db.Uuid`                         |
| `tenantId`     | `String?       @map("tenant_id") @db.Uuid`                            |
| `carrierId`    | `String        @map("carrier_id") @db.Uuid`                           |
| `divisionCode` | `String        @map("division_code")`                                 |
| `reason`       | `String`                                                              |
| `isActive`     | `Boolean       @default(true) @map("is_active")`                      |
| `startAt`      | `DateTime?     @map("start_at") @db.Timestamptz(6)`                   |
| `endAt`        | `DateTime?     @map("end_at") @db.Timestamptz(6)`                     |
| `createdAt`    | `DateTime      @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`    | `DateTime      @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`       | `Tenant?       @relation(fields: [tenantId], references: [id])`       |
| `carrier`      | `Carrier       @relation(fields: [carrierId], references: [id])`      |
| `division`     | `AdminDivision @relation(fields: [divisionCode], references: [code])` |

```prisma
@@index([tenantId, carrierId, divisionCode, isActive])
@@map("carrier_blackout_zones")
```

### TenantCarrierCredential

Bảng `tenant_carrier_credentials`. Source `packages/db/prisma/schema.prisma:871`.

| Field                  | Prisma type và attributes                                                            |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `id`                   | `String                       @id @default(uuid()) @db.Uuid`                         |
| `tenantId`             | `String                       @map("tenant_id") @db.Uuid`                            |
| `carrierId`            | `String                       @map("carrier_id") @db.Uuid`                           |
| `name`                 | `String`                                                                             |
| `environment`          | `DeploymentEnvironment`                                                              |
| `authType`             | `CarrierCredentialAuthType    @map("auth_type")`                                     |
| `encryptedCredentials` | `Json                         @map("encrypted_credentials") @db.JsonB`               |
| `accessTokenExpiresAt` | `DateTime?                    @map("access_token_expires_at") @db.Timestamptz(6)`    |
| `maskedPreview`        | `String                       @map("masked_preview")`                                |
| `status`               | `CarrierCredentialStatus      @default(UNVERIFIED)`                                  |
| `lastPingAt`           | `DateTime?                    @map("last_ping_at") @db.Timestamptz(6)`               |
| `lastPingMessage`      | `String?                      @map("last_ping_message")`                             |
| `createdAt`            | `DateTime                     @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`            | `DateTime                     @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`            | `DateTime?                    @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`               | `Tenant                       @relation(fields: [tenantId], references: [id])`       |
| `carrier`              | `Carrier                      @relation(fields: [carrierId], references: [id])`      |
| `warehouses`           | `WarehouseCarrierCredential[]`                                                       |
| `dispatchDecisions`    | `DispatchDecision[]`                                                                 |
| `dispatchAttempts`     | `DispatchAttempt[]`                                                                  |
| `shipments`            | `Shipment[]`                                                                         |

```prisma
@@index([tenantId, carrierId, environment])
@@index([tenantId, status])
@@map("tenant_carrier_credentials")
```

### WarehouseCarrierCredential

Bảng `warehouse_carrier_credentials`. Source `packages/db/prisma/schema.prisma:899`.

| Field          | Prisma type và attributes                                                       |
| -------------- | ------------------------------------------------------------------------------- |
| `tenantId`     | `String                  @map("tenant_id") @db.Uuid`                            |
| `warehouseId`  | `String                  @map("warehouse_id") @db.Uuid`                         |
| `credentialId` | `String                  @map("credential_id") @db.Uuid`                        |
| `isDefault`    | `Boolean                 @default(false) @map("is_default")`                    |
| `isActive`     | `Boolean                 @default(true) @map("is_active")`                      |
| `createdAt`    | `DateTime                @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`    | `DateTime                @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`       | `Tenant                  @relation(fields: [tenantId], references: [id])`       |
| `warehouse`    | `Warehouse               @relation(fields: [warehouseId], references: [id])`    |
| `credential`   | `TenantCarrierCredential @relation(fields: [credentialId], references: [id])`   |

```prisma
@@id([warehouseId, credentialId])
@@index([tenantId, warehouseId, isActive])
@@index([credentialId])
@@map("warehouse_carrier_credentials")
```

### InventoryStock

Bảng `inventory_stocks`. Source `packages/db/prisma/schema.prisma:917`.

| Field          | Prisma type và attributes                                         |
| -------------- | ----------------------------------------------------------------- |
| `id`           | `String    @id @default(uuid()) @db.Uuid`                         |
| `tenantId`     | `String    @map("tenant_id") @db.Uuid`                            |
| `warehouseId`  | `String    @map("warehouse_id") @db.Uuid`                         |
| `productId`    | `String    @map("product_id") @db.Uuid`                           |
| `onHandQty`    | `Int       @default(0) @map("on_hand_qty")`                       |
| `reservedQty`  | `Int       @default(0) @map("reserved_qty")`                      |
| `availableQty` | `Int       @default(dbgenerated()) @map("available_qty")`         |
| `createdAt`    | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`    | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`       | `Tenant    @relation(fields: [tenantId], references: [id])`       |
| `warehouse`    | `Warehouse @relation(fields: [warehouseId], references: [id])`    |
| `product`      | `Product   @relation(fields: [productId], references: [id])`      |

```prisma
@@unique([warehouseId, productId])
@@index([tenantId, productId, availableQty])
@@map("inventory_stocks")
```

### InventoryReservation

Bảng `inventory_reservations`. Source `packages/db/prisma/schema.prisma:936`.

| Field                | Prisma type và attributes                                                              |
| -------------------- | -------------------------------------------------------------------------------------- |
| `id`                 | `String                     @id @default(uuid()) @db.Uuid`                             |
| `tenantId`           | `String                     @map("tenant_id") @db.Uuid`                                |
| `fulfillmentOrderId` | `String                     @map("fulfillment_order_id") @db.Uuid`                     |
| `productId`          | `String                     @map("product_id") @db.Uuid`                               |
| `warehouseId`        | `String                     @map("warehouse_id") @db.Uuid`                             |
| `qty`                | `Int`                                                                                  |
| `status`             | `InventoryReservationStatus @default(ACTIVE)`                                          |
| `expiresAt`          | `DateTime                   @map("expires_at") @db.Timestamptz(6)`                     |
| `createdAt`          | `DateTime                   @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`          | `DateTime                   @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `tenant`             | `Tenant                     @relation(fields: [tenantId], references: [id])`           |
| `fulfillmentOrder`   | `FulfillmentOrder           @relation(fields: [fulfillmentOrderId], references: [id])` |
| `product`            | `Product                    @relation(fields: [productId], references: [id])`          |
| `warehouse`          | `Warehouse                  @relation(fields: [warehouseId], references: [id])`        |

```prisma
@@index([tenantId, status, expiresAt])
@@index([fulfillmentOrderId])
@@index([warehouseId, productId])
@@map("inventory_reservations")
```

### InventoryTransaction

Bảng `inventory_transactions`. Source `packages/db/prisma/schema.prisma:958`.

| Field           | Prisma type và attributes                                                        |
| --------------- | -------------------------------------------------------------------------------- |
| `id`            | `String                   @id @default(uuid()) @db.Uuid`                         |
| `tenantId`      | `String                   @map("tenant_id") @db.Uuid`                            |
| `productId`     | `String                   @map("product_id") @db.Uuid`                           |
| `warehouseId`   | `String                   @map("warehouse_id") @db.Uuid`                         |
| `type`          | `InventoryTransactionType`                                                       |
| `onHandDelta`   | `Int                      @map("on_hand_delta")`                                 |
| `reservedDelta` | `Int                      @map("reserved_delta")`                                |
| `onHandAfter`   | `Int                      @map("on_hand_after")`                                 |
| `reservedAfter` | `Int                      @map("reserved_after")`                                |
| `refType`       | `String                   @map("ref_type")`                                      |
| `refId`         | `String                   @map("ref_id") @db.Uuid`                               |
| `createdAt`     | `DateTime                 @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`     | `DateTime                 @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`        | `Tenant                   @relation(fields: [tenantId], references: [id])`       |
| `product`       | `Product                  @relation(fields: [productId], references: [id])`      |
| `warehouse`     | `Warehouse                @relation(fields: [warehouseId], references: [id])`    |

```prisma
@@index([tenantId, productId, warehouseId, createdAt])
@@index([tenantId, refType, refId])
@@map("inventory_transactions")
```

### RoutingRule

Bảng `routing_rules`. Source `packages/db/prisma/schema.prisma:981`.

| Field               | Prisma type và attributes                                                    |
| ------------------- | ---------------------------------------------------------------------------- |
| `id`                | `String               @id @default(uuid()) @db.Uuid`                         |
| `tenantId`          | `String               @map("tenant_id") @db.Uuid`                            |
| `name`              | `String`                                                                     |
| `condition`         | `Json                 @db.JsonB`                                             |
| `action`            | `Json                 @db.JsonB`                                             |
| `priority`          | `Int`                                                                        |
| `stopOnMatch`       | `Boolean              @default(true) @map("stop_on_match")`                  |
| `currentVersion`    | `Int                  @default(1) @map("current_version")`                   |
| `isActive`          | `Boolean              @default(true) @map("is_active")`                      |
| `createdAt`         | `DateTime             @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`         | `DateTime             @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`         | `DateTime?            @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`            | `Tenant               @relation(fields: [tenantId], references: [id])`       |
| `versions`          | `RoutingRuleVersion[]`                                                       |
| `simulationLogs`    | `RuleSimulationLog[]`                                                        |
| `dispatchDecisions` | `DispatchDecision[]`                                                         |

```prisma
@@index([tenantId, isActive, priority])
@@map("routing_rules")
```

### RoutingRuleVersion

Bảng `routing_rule_versions`. Source `packages/db/prisma/schema.prisma:1003`.

| Field       | Prisma type và attributes                                                            |
| ----------- | ------------------------------------------------------------------------------------ |
| `id`        | `String      @id @default(uuid()) @db.Uuid`                                          |
| `tenantId`  | `String      @map("tenant_id") @db.Uuid`                                             |
| `ruleId`    | `String      @map("rule_id") @db.Uuid`                                               |
| `version`   | `Int`                                                                                |
| `snapshot`  | `Json        @db.JsonB`                                                              |
| `createdBy` | `String      @map("created_by") @db.Uuid`                                            |
| `createdAt` | `DateTime    @default(now()) @map("created_at") @db.Timestamptz(6)`                  |
| `updatedAt` | `DateTime    @updatedAt @map("updated_at") @db.Timestamptz(6)`                       |
| `tenant`    | `Tenant      @relation(fields: [tenantId], references: [id])`                        |
| `rule`      | `RoutingRule @relation(fields: [ruleId], references: [id])`                          |
| `creator`   | `User        @relation("RuleVersionCreator", fields: [createdBy], references: [id])` |

```prisma
@@unique([ruleId, version])
@@index([tenantId, ruleId])
@@index([createdBy])
@@map("routing_rule_versions")
```

### RuleSimulationLog

Bảng `rule_simulation_logs`. Source `packages/db/prisma/schema.prisma:1022`.

| Field       | Prisma type và attributes                                                           |
| ----------- | ----------------------------------------------------------------------------------- |
| `id`        | `String      @id @default(uuid()) @db.Uuid`                                         |
| `tenantId`  | `String      @map("tenant_id") @db.Uuid`                                            |
| `ruleId`    | `String      @map("rule_id") @db.Uuid`                                              |
| `input`     | `Json        @db.JsonB`                                                             |
| `output`    | `Json        @db.JsonB`                                                             |
| `createdBy` | `String      @map("created_by") @db.Uuid`                                           |
| `createdAt` | `DateTime    @default(now()) @map("created_at") @db.Timestamptz(6)`                 |
| `updatedAt` | `DateTime    @updatedAt @map("updated_at") @db.Timestamptz(6)`                      |
| `tenant`    | `Tenant      @relation(fields: [tenantId], references: [id])`                       |
| `rule`      | `RoutingRule @relation(fields: [ruleId], references: [id])`                         |
| `creator`   | `User        @relation("SimulationCreator", fields: [createdBy], references: [id])` |

```prisma
@@index([tenantId, ruleId, createdAt])
@@index([createdBy])
@@map("rule_simulation_logs")
```

### FallbackChain

Bảng `fallback_chains`. Source `packages/db/prisma/schema.prisma:1040`.

| Field       | Prisma type và attributes                                                   |
| ----------- | --------------------------------------------------------------------------- |
| `id`        | `String              @id @default(uuid()) @db.Uuid`                         |
| `tenantId`  | `String              @map("tenant_id") @db.Uuid`                            |
| `name`      | `String`                                                                    |
| `isDefault` | `Boolean             @default(false) @map("is_default")`                    |
| `isActive`  | `Boolean             @default(true) @map("is_active")`                      |
| `createdAt` | `DateTime            @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime            @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt` | `DateTime?           @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`    | `Tenant              @relation(fields: [tenantId], references: [id])`       |
| `items`     | `FallbackChainItem[]`                                                       |

```prisma
@@index([tenantId, isActive, isDefault])
@@map("fallback_chains")
```

### FallbackChainItem

Bảng `fallback_chain_items`. Source `packages/db/prisma/schema.prisma:1056`.

| Field       | Prisma type và attributes                                              |
| ----------- | ---------------------------------------------------------------------- |
| `chainId`   | `String         @map("chain_id") @db.Uuid`                             |
| `position`  | `Int`                                                                  |
| `carrierId` | `String         @map("carrier_id") @db.Uuid`                           |
| `serviceId` | `String         @map("service_id") @db.Uuid`                           |
| `createdAt` | `DateTime       @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime       @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `chain`     | `FallbackChain  @relation(fields: [chainId], references: [id])`        |
| `carrier`   | `Carrier        @relation(fields: [carrierId], references: [id])`      |
| `service`   | `CarrierService @relation(fields: [serviceId], references: [id])`      |

```prisma
@@id([chainId, position])
@@index([carrierId])
@@index([serviceId])
@@map("fallback_chain_items")
```

### Order

Bảng `orders`. Source `packages/db/prisma/schema.prisma:1073`.

| Field                 | Prisma type và attributes                                                    |
| --------------------- | ---------------------------------------------------------------------------- |
| `id`                  | `String               @id @default(uuid()) @db.Uuid`                         |
| `tenantId`            | `String               @map("tenant_id") @db.Uuid`                            |
| `externalOrderCode`   | `String               @map("external_order_code")`                           |
| `sourceChannel`       | `String               @map("source_channel")`                                |
| `recipientName`       | `String               @map("recipient_name")`                                |
| `recipientPhone`      | `String               @map("recipient_phone")`                               |
| `recipientAddress`    | `String               @map("recipient_address")`                             |
| `toProvinceCode`      | `String               @map("to_province_code")`                              |
| `toDistrictCode`      | `String               @map("to_district_code")`                              |
| `toWardCode`          | `String               @map("to_ward_code")`                                  |
| `addressNormalizedAt` | `DateTime?            @map("address_normalized_at") @db.Timestamptz(6)`      |
| `declaredValue`       | `Decimal              @map("declared_value") @db.Decimal(14, 2)`             |
| `codAmount`           | `Decimal              @map("cod_amount") @db.Decimal(14, 2)`                 |
| `totalAmount`         | `Decimal              @map("total_amount") @db.Decimal(14, 2)`               |
| `shippingFeePayer`    | `ShippingFeePayer     @map("shipping_fee_payer")`                            |
| `customerShippingFee` | `Decimal              @map("customer_shipping_fee") @db.Decimal(14, 2)`      |
| `deliveryNote`        | `String?              @map("delivery_note")`                                 |
| `internalNote`        | `String?              @map("internal_note")`                                 |
| `status`              | `OrderStatus          @default(RECEIVED)`                                    |
| `createdAt`           | `DateTime             @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`           | `DateTime             @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`              | `Tenant               @relation(fields: [tenantId], references: [id])`       |
| `items`               | `OrderItem[]`                                                                |
| `fulfillmentOrders`   | `FulfillmentOrder[]`                                                         |
| `statusHistory`       | `OrderStatusHistory[]`                                                       |

```prisma
@@unique([tenantId, externalOrderCode])
@@index([tenantId, status, createdAt])
@@map("orders")
```

### OrderItem

Bảng `order_items`. Source `packages/db/prisma/schema.prisma:1105`.

| Field       | Prisma type và attributes                                        |
| ----------- | ---------------------------------------------------------------- |
| `id`        | `String   @id @default(uuid()) @db.Uuid`                         |
| `tenantId`  | `String   @map("tenant_id") @db.Uuid`                            |
| `orderId`   | `String   @map("order_id") @db.Uuid`                             |
| `productId` | `String   @map("product_id") @db.Uuid`                           |
| `qty`       | `Int`                                                            |
| `unitPrice` | `Decimal  @map("unit_price") @db.Decimal(14, 2)`                 |
| `createdAt` | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`    | `Tenant   @relation(fields: [tenantId], references: [id])`       |
| `order`     | `Order    @relation(fields: [orderId], references: [id])`        |
| `product`   | `Product  @relation(fields: [productId], references: [id])`      |

```prisma
@@unique([orderId, productId])
@@index([tenantId, orderId])
@@index([productId])
@@map("order_items")
```

### FulfillmentOrder

Bảng `fulfillment_orders`. Source `packages/db/prisma/schema.prisma:1124`.

| Field                   | Prisma type và attributes                                                      |
| ----------------------- | ------------------------------------------------------------------------------ |
| `id`                    | `String                 @id @default(uuid()) @db.Uuid`                         |
| `tenantId`              | `String                 @map("tenant_id") @db.Uuid`                            |
| `parentOrderId`         | `String                 @map("parent_order_id") @db.Uuid`                      |
| `warehouseId`           | `String                 @map("warehouse_id") @db.Uuid`                         |
| `sequenceNo`            | `Int                    @map("sequence_no")`                                   |
| `codAmount`             | `Decimal                @map("cod_amount") @db.Decimal(14, 2)`                 |
| `chargeableWeightG`     | `Int                    @map("chargeable_weight_g")`                           |
| `status`                | `FulfillmentOrderStatus @default(CREATED)`                                     |
| `createdAt`             | `DateTime               @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`             | `DateTime               @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`                | `Tenant                 @relation(fields: [tenantId], references: [id])`       |
| `parentOrder`           | `Order                  @relation(fields: [parentOrderId], references: [id])`  |
| `warehouse`             | `Warehouse              @relation(fields: [warehouseId], references: [id])`    |
| `items`                 | `FulfillmentOrderItem[]`                                                       |
| `inventoryReservations` | `InventoryReservation[]`                                                       |
| `rateQuotes`            | `RateQuote[]`                                                                  |
| `dispatchDecision`      | `DispatchDecision?`                                                            |
| `dispatchAttempts`      | `DispatchAttempt[]`                                                            |
| `shipment`              | `Shipment?`                                                                    |
| `integrationFailures`   | `IntegrationFailure[]`                                                         |

```prisma
@@unique([parentOrderId, sequenceNo])
@@index([tenantId, status, createdAt])
@@index([warehouseId])
@@map("fulfillment_orders")
```

### FulfillmentOrderItem

Bảng `fulfillment_order_items`. Source `packages/db/prisma/schema.prisma:1152`.

| Field                | Prisma type và attributes                                                    |
| -------------------- | ---------------------------------------------------------------------------- |
| `id`                 | `String           @id @default(uuid()) @db.Uuid`                             |
| `tenantId`           | `String           @map("tenant_id") @db.Uuid`                                |
| `fulfillmentOrderId` | `String           @map("fulfillment_order_id") @db.Uuid`                     |
| `productId`          | `String           @map("product_id") @db.Uuid`                               |
| `qty`                | `Int`                                                                        |
| `createdAt`          | `DateTime         @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`          | `DateTime         @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `tenant`             | `Tenant           @relation(fields: [tenantId], references: [id])`           |
| `fulfillmentOrder`   | `FulfillmentOrder @relation(fields: [fulfillmentOrderId], references: [id])` |
| `product`            | `Product          @relation(fields: [productId], references: [id])`          |

```prisma
@@unique([fulfillmentOrderId, productId])
@@index([tenantId, fulfillmentOrderId])
@@index([productId])
@@map("fulfillment_order_items")
```

### OrderStatusHistory

Bảng `order_status_history`. Source `packages/db/prisma/schema.prisma:1170`.

| Field        | Prisma type và attributes                                                             |
| ------------ | ------------------------------------------------------------------------------------- |
| `id`         | `String       @id @default(uuid()) @db.Uuid`                                          |
| `tenantId`   | `String       @map("tenant_id") @db.Uuid`                                             |
| `orderId`    | `String       @map("order_id") @db.Uuid`                                              |
| `fromStatus` | `OrderStatus? @map("from_status")`                                                    |
| `toStatus`   | `OrderStatus  @map("to_status")`                                                      |
| `changedBy`  | `String?      @map("changed_by") @db.Uuid`                                            |
| `reason`     | `String?`                                                                             |
| `changedAt`  | `DateTime     @default(now()) @map("changed_at") @db.Timestamptz(6)`                  |
| `createdAt`  | `DateTime     @default(now()) @map("created_at") @db.Timestamptz(6)`                  |
| `updatedAt`  | `DateTime     @updatedAt @map("updated_at") @db.Timestamptz(6)`                       |
| `tenant`     | `Tenant       @relation(fields: [tenantId], references: [id])`                        |
| `order`      | `Order        @relation(fields: [orderId], references: [id])`                         |
| `changer`    | `User?        @relation("OrderStatusChanger", fields: [changedBy], references: [id])` |

```prisma
@@index([tenantId, orderId, changedAt])
@@index([changedBy])
@@map("order_status_history")
```

### IdempotencyKey

Bảng `idempotency_keys`. Source `packages/db/prisma/schema.prisma:1190`.

| Field            | Prisma type và attributes                                        |
| ---------------- | ---------------------------------------------------------------- |
| `id`             | `String   @id @default(uuid()) @db.Uuid`                         |
| `tenantId`       | `String   @map("tenant_id") @db.Uuid`                            |
| `scope`          | `String`                                                         |
| `key`            | `String`                                                         |
| `responseStatus` | `Int      @map("response_status")`                               |
| `responseBody`   | `Json     @map("response_body") @db.JsonB`                       |
| `expiresAt`      | `DateTime @map("expires_at") @db.Timestamptz(6)`                 |
| `createdAt`      | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`      | `DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`         | `Tenant   @relation(fields: [tenantId], references: [id])`       |

```prisma
@@unique([tenantId, scope, key])
@@index([tenantId, expiresAt])
@@map("idempotency_keys")
```

### CarrierZone

Bảng `carrier_zones`. Source `packages/db/prisma/schema.prisma:1207`.

| Field          | Prisma type và attributes                                        |
| -------------- | ---------------------------------------------------------------- |
| `id`           | `String   @id @default(uuid()) @db.Uuid`                         |
| `carrierId`    | `String   @map("carrier_id") @db.Uuid`                           |
| `fromProvince` | `String   @map("from_province")`                                 |
| `toProvince`   | `String   @map("to_province")`                                   |
| `zone`         | `String`                                                         |
| `etaDays`      | `Int      @map("eta_days")`                                      |
| `createdAt`    | `DateTime @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`    | `DateTime @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `carrier`      | `Carrier  @relation(fields: [carrierId], references: [id])`      |

```prisma
@@unique([carrierId, fromProvince, toProvince])
@@map("carrier_zones")
```

### CarrierRateCard

Bảng `carrier_rate_cards`. Source `packages/db/prisma/schema.prisma:1222`.

| Field         | Prisma type và attributes                                              |
| ------------- | ---------------------------------------------------------------------- |
| `id`          | `String         @id @default(uuid()) @db.Uuid`                         |
| `carrierId`   | `String         @map("carrier_id") @db.Uuid`                           |
| `tenantId`    | `String?        @map("tenant_id") @db.Uuid`                            |
| `serviceId`   | `String         @map("service_id") @db.Uuid`                           |
| `zone`        | `String`                                                               |
| `baseWeightG` | `Int            @map("base_weight_g")`                                 |
| `basePrice`   | `Decimal        @map("base_price") @db.Decimal(14, 2)`                 |
| `stepWeightG` | `Int            @map("step_weight_g")`                                 |
| `stepPrice`   | `Decimal        @map("step_price") @db.Decimal(14, 2)`                 |
| `maxWeightG`  | `Int?           @map("max_weight_g")`                                  |
| `effectiveAt` | `DateTime       @map("effective_at") @db.Timestamptz(6)`               |
| `effectiveTo` | `DateTime?      @map("effective_to") @db.Timestamptz(6)`               |
| `createdAt`   | `DateTime       @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`   | `DateTime       @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt`   | `DateTime?      @map("deleted_at") @db.Timestamptz(6)`                 |
| `carrier`     | `Carrier        @relation(fields: [carrierId], references: [id])`      |
| `tenant`      | `Tenant?        @relation(fields: [tenantId], references: [id])`       |
| `service`     | `CarrierService @relation(fields: [serviceId], references: [id])`      |

```prisma
@@index([tenantId, carrierId, serviceId, zone, effectiveAt])
@@map("carrier_rate_cards")
```

### RateQuote

Bảng `rate_quotes`. Source `packages/db/prisma/schema.prisma:1246`.

| Field                | Prisma type và attributes                                                    |
| -------------------- | ---------------------------------------------------------------------------- |
| `id`                 | `String           @id @default(uuid()) @db.Uuid`                             |
| `tenantId`           | `String           @map("tenant_id") @db.Uuid`                                |
| `fulfillmentOrderId` | `String           @map("fulfillment_order_id") @db.Uuid`                     |
| `carrierId`          | `String           @map("carrier_id") @db.Uuid`                               |
| `serviceId`          | `String           @map("service_id") @db.Uuid`                               |
| `quotedPrice`        | `Decimal?         @map("quoted_price") @db.Decimal(14, 2)`                   |
| `isSelected`         | `Boolean          @default(false) @map("is_selected")`                       |
| `errorCode`          | `String?          @map("error_code")`                                        |
| `durationMs`         | `Int              @map("duration_ms")`                                       |
| `createdAt`          | `DateTime         @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`          | `DateTime         @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `tenant`             | `Tenant           @relation(fields: [tenantId], references: [id])`           |
| `fulfillmentOrder`   | `FulfillmentOrder @relation(fields: [fulfillmentOrderId], references: [id])` |
| `carrier`            | `Carrier          @relation(fields: [carrierId], references: [id])`          |
| `service`            | `CarrierService   @relation(fields: [serviceId], references: [id])`          |

```prisma
@@index([tenantId, fulfillmentOrderId])
@@index([carrierId, serviceId])
@@map("rate_quotes")
```

### DispatchDecision

Bảng `dispatch_decisions`. Source `packages/db/prisma/schema.prisma:1268`.

| Field                  | Prisma type và attributes                                                             |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `id`                   | `String                  @id @default(uuid()) @db.Uuid`                               |
| `tenantId`             | `String                  @map("tenant_id") @db.Uuid`                                  |
| `fulfillmentOrderId`   | `String                  @unique @map("fulfillment_order_id") @db.Uuid`               |
| `matchedRuleId`        | `String?                 @map("matched_rule_id") @db.Uuid`                            |
| `ruleVersion`          | `Int?                    @map("rule_version")`                                        |
| `selectedCarrierId`    | `String                  @map("selected_carrier_id") @db.Uuid`                        |
| `selectedServiceId`    | `String                  @map("selected_service_id") @db.Uuid`                        |
| `selectedCredentialId` | `String                  @map("selected_credential_id") @db.Uuid`                     |
| `decisionReason`       | `String                  @map("decision_reason")`                                     |
| `createdAt`            | `DateTime                @default(now()) @map("created_at") @db.Timestamptz(6)`       |
| `updatedAt`            | `DateTime                @updatedAt @map("updated_at") @db.Timestamptz(6)`            |
| `tenant`               | `Tenant                  @relation(fields: [tenantId], references: [id])`             |
| `fulfillmentOrder`     | `FulfillmentOrder        @relation(fields: [fulfillmentOrderId], references: [id])`   |
| `matchedRule`          | `RoutingRule?            @relation(fields: [matchedRuleId], references: [id])`        |
| `selectedCarrier`      | `Carrier                 @relation(fields: [selectedCarrierId], references: [id])`    |
| `selectedService`      | `CarrierService          @relation(fields: [selectedServiceId], references: [id])`    |
| `selectedCredential`   | `TenantCarrierCredential @relation(fields: [selectedCredentialId], references: [id])` |

```prisma
@@index([tenantId, createdAt])
@@index([matchedRuleId])
@@index([selectedCarrierId])
@@index([selectedServiceId])
@@index([selectedCredentialId])
@@map("dispatch_decisions")
```

### DispatchAttempt

Bảng `dispatch_attempts`. Source `packages/db/prisma/schema.prisma:1295`.

| Field                | Prisma type và attributes                                                           |
| -------------------- | ----------------------------------------------------------------------------------- |
| `id`                 | `String                  @id @default(uuid()) @db.Uuid`                             |
| `tenantId`           | `String                  @map("tenant_id") @db.Uuid`                                |
| `fulfillmentOrderId` | `String                  @map("fulfillment_order_id") @db.Uuid`                     |
| `attemptNo`          | `Int                     @map("attempt_no")`                                        |
| `carrierId`          | `String                  @map("carrier_id") @db.Uuid`                               |
| `credentialId`       | `String                  @map("credential_id") @db.Uuid`                            |
| `isFallback`         | `Boolean                 @default(false) @map("is_fallback")`                       |
| `outcome`            | `DispatchAttemptOutcome`                                                            |
| `durationMs`         | `Int                     @map("duration_ms")`                                       |
| `createdAt`          | `DateTime                @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`          | `DateTime                @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `tenant`             | `Tenant                  @relation(fields: [tenantId], references: [id])`           |
| `fulfillmentOrder`   | `FulfillmentOrder        @relation(fields: [fulfillmentOrderId], references: [id])` |
| `carrier`            | `Carrier                 @relation(fields: [carrierId], references: [id])`          |
| `credential`         | `TenantCarrierCredential @relation(fields: [credentialId], references: [id])`       |

```prisma
@@unique([fulfillmentOrderId, attemptNo])
@@index([tenantId, createdAt])
@@index([carrierId, outcome])
@@index([credentialId])
@@map("dispatch_attempts")
```

### Shipment

Bảng `shipments`. Source `packages/db/prisma/schema.prisma:1319`.

| Field                     | Prisma type và attributes                                                                 |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| `id`                      | `String                        @id @default(uuid()) @db.Uuid`                             |
| `tenantId`                | `String                        @map("tenant_id") @db.Uuid`                                |
| `fulfillmentOrderId`      | `String                        @unique @map("fulfillment_order_id") @db.Uuid`             |
| `carrierId`               | `String                        @map("carrier_id") @db.Uuid`                               |
| `serviceId`               | `String                        @map("service_id") @db.Uuid`                               |
| `credentialId`            | `String                        @map("credential_id") @db.Uuid`                            |
| `trackingNumber`          | `String                        @map("tracking_number")`                                   |
| `labelUrl`                | `String?                       @map("label_url")`                                         |
| `chargeableWeightG`       | `Int                           @map("chargeable_weight_g")`                               |
| `shippingFee`             | `Decimal                       @map("shipping_fee") @db.Decimal(14, 2)`                   |
| `status`                  | `String`                                                                                  |
| `pickedUpAt`              | `DateTime?                     @map("picked_up_at") @db.Timestamptz(6)`                   |
| `deliveredAt`             | `DateTime?                     @map("delivered_at") @db.Timestamptz(6)`                   |
| `cancelledAt`             | `DateTime?                     @map("cancelled_at") @db.Timestamptz(6)`                   |
| `createdAt`               | `DateTime                      @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`               | `DateTime                      @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `tenant`                  | `Tenant                        @relation(fields: [tenantId], references: [id])`           |
| `fulfillmentOrder`        | `FulfillmentOrder              @relation(fields: [fulfillmentOrderId], references: [id])` |
| `carrier`                 | `Carrier                       @relation(fields: [carrierId], references: [id])`          |
| `service`                 | `CarrierService                @relation(fields: [serviceId], references: [id])`          |
| `credential`              | `TenantCarrierCredential       @relation(fields: [credentialId], references: [id])`       |
| `standardStatus`          | `StandardShipmentStatus        @relation(fields: [status], references: [code])`           |
| `trackingEvents`          | `TrackingEvent[]`                                                                         |
| `reconciliationRecords`   | `ReconciliationRecord[]`                                                                  |
| `reconciliationOverrides` | `ReconciliationMatchOverride[]`                                                           |

```prisma
@@unique([carrierId, trackingNumber])
@@index([tenantId, status, createdAt])
@@index([credentialId])
@@map("shipments")
```

### TrackingEvent

Bảng `tracking_events`. Source `packages/db/prisma/schema.prisma:1352`.

| Field             | Prisma type và attributes                                                        |
| ----------------- | -------------------------------------------------------------------------------- |
| `id`              | `String                 @id @default(uuid()) @db.Uuid`                           |
| `tenantId`        | `String                 @map("tenant_id") @db.Uuid`                              |
| `shipmentId`      | `String                 @map("shipment_id") @db.Uuid`                            |
| `externalEventId` | `String                 @map("external_event_id")`                               |
| `eventCode`       | `String                 @map("event_code")`                                      |
| `standardStatus`  | `String                 @map("standard_status")`                                 |
| `eventTime`       | `DateTime               @map("event_time") @db.Timestamptz(6)`                   |
| `location`        | `String?`                                                                        |
| `description`     | `String?`                                                                        |
| `createdAt`       | `DateTime               @default(now()) @map("created_at") @db.Timestamptz(6)`   |
| `updatedAt`       | `DateTime               @updatedAt @map("updated_at") @db.Timestamptz(6)`        |
| `tenant`          | `Tenant                 @relation(fields: [tenantId], references: [id])`         |
| `shipment`        | `Shipment               @relation(fields: [shipmentId], references: [id])`       |
| `standard`        | `StandardShipmentStatus @relation(fields: [standardStatus], references: [code])` |

```prisma
@@unique([shipmentId, externalEventId])
@@index([tenantId, shipmentId, eventTime])
@@index([standardStatus])
@@map("tracking_events")
```

### ReconciliationBatch

Bảng `reconciliation_batches`. Source `packages/db/prisma/schema.prisma:1374`.

| Field           | Prisma type và attributes                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `id`            | `String                    @id @default(uuid()) @db.Uuid`                                      |
| `tenantId`      | `String                    @map("tenant_id") @db.Uuid`                                         |
| `carrierId`     | `String                    @map("carrier_id") @db.Uuid`                                        |
| `filePath`      | `String                    @map("file_path")`                                                  |
| `fileName`      | `String                    @map("file_name")`                                                  |
| `totalRows`     | `Int                       @default(0) @map("total_rows")`                                     |
| `processedRows` | `Int                       @default(0) @map("processed_rows")`                                 |
| `status`        | `ReconciliationBatchStatus @default(PROCESSING)`                                               |
| `uploadedBy`    | `String                    @map("uploaded_by") @db.Uuid`                                       |
| `createdAt`     | `DateTime                  @default(now()) @map("created_at") @db.Timestamptz(6)`              |
| `updatedAt`     | `DateTime                  @updatedAt @map("updated_at") @db.Timestamptz(6)`                   |
| `tenant`        | `Tenant                    @relation(fields: [tenantId], references: [id])`                    |
| `carrier`       | `Carrier                   @relation(fields: [carrierId], references: [id])`                   |
| `uploader`      | `User                      @relation("BatchUploader", fields: [uploadedBy], references: [id])` |
| `records`       | `ReconciliationRecord[]`                                                                       |

```prisma
@@index([tenantId, status, createdAt])
@@index([carrierId])
@@index([uploadedBy])
@@map("reconciliation_batches")
```

### ReconciliationRecord

Bảng `reconciliation_records`. Source `packages/db/prisma/schema.prisma:1397`.

| Field                       | Prisma type và attributes                                                             |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `id`                        | `String                       @id @default(uuid()) @db.Uuid`                          |
| `tenantId`                  | `String                       @map("tenant_id") @db.Uuid`                             |
| `batchId`                   | `String                       @map("batch_id") @db.Uuid`                              |
| `rowNumber`                 | `Int                          @map("row_number")`                                     |
| `trackingNumber`            | `String                       @map("tracking_number")`                                |
| `shipmentId`                | `String?                      @map("shipment_id") @db.Uuid`                           |
| `expectedFee`               | `Decimal                      @map("expected_fee") @db.Decimal(14, 2)`                |
| `actualFee`                 | `Decimal                      @map("actual_fee") @db.Decimal(14, 2)`                  |
| `feeDifference`             | `Decimal                      @map("fee_difference") @db.Decimal(14, 2)`              |
| `expectedCodAmount`         | `Decimal                      @map("expected_cod_amount") @db.Decimal(14, 2)`         |
| `actualCollectedCodAmount`  | `Decimal?                     @map("actual_collected_cod_amount") @db.Decimal(14, 2)` |
| `actualRemittedCodAmount`   | `Decimal?                     @map("actual_remitted_cod_amount") @db.Decimal(14, 2)`  |
| `codDifference`             | `Decimal?                     @map("cod_difference") @db.Decimal(14, 2)`              |
| `expectedChargeableWeightG` | `Int                          @map("expected_chargeable_weight_g")`                   |
| `actualChargeableWeightG`   | `Int?                         @map("actual_chargeable_weight_g")`                     |
| `weightDifferenceG`         | `Int?                         @map("weight_difference_g")`                            |
| `matchStatus`               | `ReconciliationMatchStatus    @map("match_status")`                                   |
| `discrepancyTypes`          | `String[]                     @map("discrepancy_types")`                              |
| `rawData`                   | `Json                         @map("raw_data") @db.JsonB`                             |
| `createdAt`                 | `DateTime                     @default(now()) @map("created_at") @db.Timestamptz(6)`  |
| `updatedAt`                 | `DateTime                     @updatedAt @map("updated_at") @db.Timestamptz(6)`       |
| `tenant`                    | `Tenant                       @relation(fields: [tenantId], references: [id])`        |
| `batch`                     | `ReconciliationBatch          @relation(fields: [batchId], references: [id])`         |
| `shipment`                  | `Shipment?                    @relation(fields: [shipmentId], references: [id])`      |
| `override`                  | `ReconciliationMatchOverride?`                                                        |
| `disputeItems`              | `DisputeTicketItem[]`                                                                 |

```prisma
@@unique([batchId, rowNumber])
@@index([tenantId, matchStatus])
@@index([tenantId, trackingNumber])
@@index([shipmentId])
@@map("reconciliation_records")
```

### ReconciliationMatchOverride

Bảng `reconciliation_match_overrides`. Source `packages/db/prisma/schema.prisma:1432`.

| Field                    | Prisma type và attributes                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `id`                     | `String               @id @default(uuid()) @db.Uuid`                                       |
| `tenantId`               | `String               @map("tenant_id") @db.Uuid`                                          |
| `recordId`               | `String               @unique @map("record_id") @db.Uuid`                                  |
| `shipmentId`             | `String               @map("shipment_id") @db.Uuid`                                        |
| `originalTrackingNumber` | `String               @map("original_tracking_number")`                                    |
| `reason`                 | `String`                                                                                   |
| `matchedBy`              | `String               @map("matched_by") @db.Uuid`                                         |
| `matchedAt`              | `DateTime             @default(now()) @map("matched_at") @db.Timestamptz(6)`               |
| `createdAt`              | `DateTime             @default(now()) @map("created_at") @db.Timestamptz(6)`               |
| `updatedAt`              | `DateTime             @updatedAt @map("updated_at") @db.Timestamptz(6)`                    |
| `tenant`                 | `Tenant               @relation(fields: [tenantId], references: [id])`                     |
| `record`                 | `ReconciliationRecord @relation(fields: [recordId], references: [id])`                     |
| `shipment`               | `Shipment             @relation(fields: [shipmentId], references: [id])`                   |
| `matcher`                | `User                 @relation("OverrideMatcher", fields: [matchedBy], references: [id])` |

```prisma
@@index([tenantId, matchedAt])
@@index([shipmentId])
@@index([matchedBy])
@@map("reconciliation_match_overrides")
```

### DisputeTicket

Bảng `dispute_tickets`. Source `packages/db/prisma/schema.prisma:1454`.

| Field             | Prisma type và attributes                                                                |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `id`              | `String              @id @default(uuid()) @db.Uuid`                                      |
| `tenantId`        | `String              @map("tenant_id") @db.Uuid`                                         |
| `code`            | `String`                                                                                 |
| `carrierId`       | `String              @map("carrier_id") @db.Uuid`                                        |
| `status`          | `DisputeTicketStatus @default(OPEN)`                                                     |
| `totalDifference` | `Decimal             @map("total_difference") @db.Decimal(14, 2)`                        |
| `note`            | `String?`                                                                                |
| `createdBy`       | `String              @map("created_by") @db.Uuid`                                        |
| `resolvedAt`      | `DateTime?           @map("resolved_at") @db.Timestamptz(6)`                             |
| `createdAt`       | `DateTime            @default(now()) @map("created_at") @db.Timestamptz(6)`              |
| `updatedAt`       | `DateTime            @updatedAt @map("updated_at") @db.Timestamptz(6)`                   |
| `tenant`          | `Tenant              @relation(fields: [tenantId], references: [id])`                    |
| `carrier`         | `Carrier             @relation(fields: [carrierId], references: [id])`                   |
| `creator`         | `User                @relation("DisputeCreator", fields: [createdBy], references: [id])` |
| `items`           | `DisputeTicketItem[]`                                                                    |

```prisma
@@unique([tenantId, code])
@@index([tenantId, status, createdAt])
@@index([carrierId])
@@index([createdBy])
@@map("dispute_tickets")
```

### DisputeTicketItem

Bảng `dispute_ticket_items`. Source `packages/db/prisma/schema.prisma:1478`.

| Field            | Prisma type và attributes                                                       |
| ---------------- | ------------------------------------------------------------------------------- |
| `ticketId`       | `String                  @map("ticket_id") @db.Uuid`                            |
| `recordId`       | `String                  @map("record_id") @db.Uuid`                            |
| `tenantId`       | `String                  @map("tenant_id") @db.Uuid`                            |
| `itemStatus`     | `DisputeTicketItemStatus @default(PENDING) @map("item_status")`                 |
| `acceptedAmount` | `Decimal?                @map("accepted_amount") @db.Decimal(14, 2)`            |
| `rejectedAmount` | `Decimal?                @map("rejected_amount") @db.Decimal(14, 2)`            |
| `resolutionNote` | `String?                 @map("resolution_note")`                               |
| `resolvedAt`     | `DateTime?               @map("resolved_at") @db.Timestamptz(6)`                |
| `createdAt`      | `DateTime                @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`      | `DateTime                @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `ticket`         | `DisputeTicket           @relation(fields: [ticketId], references: [id])`       |
| `record`         | `ReconciliationRecord    @relation(fields: [recordId], references: [id])`       |
| `tenant`         | `Tenant                  @relation(fields: [tenantId], references: [id])`       |

```prisma
@@id([ticketId, recordId])
@@index([tenantId, itemStatus])
@@index([recordId])
@@map("dispute_ticket_items")
```

### IntegrationFailure

Bảng `integration_failures`. Source `packages/db/prisma/schema.prisma:1499`.

| Field                | Prisma type và attributes                                                     |
| -------------------- | ----------------------------------------------------------------------------- |
| `id`                 | `String            @id @default(uuid()) @db.Uuid`                             |
| `tenantId`           | `String            @map("tenant_id") @db.Uuid`                                |
| `carrierId`          | `String            @map("carrier_id") @db.Uuid`                               |
| `errorCode`          | `String            @map("error_code")`                                        |
| `httpStatus`         | `Int?              @map("http_status")`                                       |
| `endpoint`           | `String`                                                                      |
| `fulfillmentOrderId` | `String?           @map("fulfillment_order_id") @db.Uuid`                     |
| `occurredAt`         | `DateTime          @default(now()) @map("occurred_at") @db.Timestamptz(6)`    |
| `createdAt`          | `DateTime          @default(now()) @map("created_at") @db.Timestamptz(6)`     |
| `updatedAt`          | `DateTime          @updatedAt @map("updated_at") @db.Timestamptz(6)`          |
| `tenant`             | `Tenant            @relation(fields: [tenantId], references: [id])`           |
| `carrier`            | `Carrier           @relation(fields: [carrierId], references: [id])`          |
| `fulfillmentOrder`   | `FulfillmentOrder? @relation(fields: [fulfillmentOrderId], references: [id])` |

```prisma
@@index([tenantId, carrierId, occurredAt])
@@index([tenantId, errorCode, occurredAt])
@@index([fulfillmentOrderId])
@@map("integration_failures")
```

### JobExecution

Bảng `job_executions`. Source `packages/db/prisma/schema.prisma:1520`.

| Field        | Prisma type và attributes                                                  |
| ------------ | -------------------------------------------------------------------------- |
| `id`         | `String             @id @default(uuid()) @db.Uuid`                         |
| `tenantId`   | `String?            @map("tenant_id") @db.Uuid`                            |
| `queueName`  | `String             @map("queue_name")`                                    |
| `jobId`      | `String             @map("job_id")`                                        |
| `status`     | `JobExecutionStatus`                                                       |
| `attempts`   | `Int                @default(0)`                                           |
| `error`      | `String?`                                                                  |
| `startedAt`  | `DateTime           @map("started_at") @db.Timestamptz(6)`                 |
| `finishedAt` | `DateTime?          @map("finished_at") @db.Timestamptz(6)`                |
| `createdAt`  | `DateTime           @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`  | `DateTime           @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`     | `Tenant?            @relation(fields: [tenantId], references: [id])`       |

```prisma
@@unique([queueName, jobId])
@@index([tenantId, status, startedAt])
@@map("job_executions")
```

### NotificationTemplate

Bảng `notification_templates`. Source `packages/db/prisma/schema.prisma:1539`.

| Field       | Prisma type và attributes                                         |
| ----------- | ----------------------------------------------------------------- |
| `id`        | `String    @id @default(uuid()) @db.Uuid`                         |
| `tenantId`  | `String?   @map("tenant_id") @db.Uuid`                            |
| `key`       | `String`                                                          |
| `channel`   | `String`                                                          |
| `subject`   | `String?`                                                         |
| `body`      | `String`                                                          |
| `isActive`  | `Boolean   @default(true) @map("is_active")`                      |
| `createdAt` | `DateTime  @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt` | `DateTime  @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `deletedAt` | `DateTime? @map("deleted_at") @db.Timestamptz(6)`                 |
| `tenant`    | `Tenant?   @relation(fields: [tenantId], references: [id])`       |

```prisma
@@index([tenantId, key, channel, isActive])
@@map("notification_templates")
```

### NotificationLog

Bảng `notification_logs`. Source `packages/db/prisma/schema.prisma:1556`.

| Field         | Prisma type và attributes                                                  |
| ------------- | -------------------------------------------------------------------------- |
| `id`          | `String             @id @default(uuid()) @db.Uuid`                         |
| `tenantId`    | `String             @map("tenant_id") @db.Uuid`                            |
| `channel`     | `String`                                                                   |
| `templateKey` | `String             @map("template_key")`                                  |
| `recipient`   | `String`                                                                   |
| `payload`     | `Json               @db.JsonB`                                             |
| `status`      | `NotificationStatus @default(PENDING)`                                     |
| `error`       | `String?`                                                                  |
| `attempts`    | `Int                @default(0)`                                           |
| `sentAt`      | `DateTime?          @map("sent_at") @db.Timestamptz(6)`                    |
| `createdAt`   | `DateTime           @default(now()) @map("created_at") @db.Timestamptz(6)` |
| `updatedAt`   | `DateTime           @updatedAt @map("updated_at") @db.Timestamptz(6)`      |
| `tenant`      | `Tenant             @relation(fields: [tenantId], references: [id])`       |

```prisma
@@index([tenantId, status, createdAt])
@@map("notification_logs")
```

### OutboxEvent

Bảng `outbox_events`. Source `packages/db/prisma/schema.prisma:1575`.

| Field           | Prisma type và attributes                                                   |
| --------------- | --------------------------------------------------------------------------- |
| `id`            | `String            @id @default(uuid()) @db.Uuid`                           |
| `tenantId`      | `String            @map("tenant_id") @db.Uuid`                              |
| `aggregateType` | `String            @map("aggregate_type")`                                  |
| `aggregateId`   | `String            @map("aggregate_id") @db.Uuid`                           |
| `type`          | `String`                                                                    |
| `payload`       | `Json              @db.JsonB`                                               |
| `status`        | `OutboxStatus      @default(PENDING)`                                       |
| `attempts`      | `Int               @default(0)`                                             |
| `availableAt`   | `DateTime          @default(now()) @map("available_at") @db.Timestamptz(6)` |
| `publishedAt`   | `DateTime?         @map("published_at") @db.Timestamptz(6)`                 |
| `lastError`     | `String?           @map("last_error")`                                      |
| `createdAt`     | `DateTime          @default(now()) @map("created_at") @db.Timestamptz(6)`   |
| `updatedAt`     | `DateTime          @updatedAt @map("updated_at") @db.Timestamptz(6)`        |
| `tenant`        | `Tenant            @relation(fields: [tenantId], references: [id])`         |
| `deliveries`    | `WebhookDelivery[]`                                                         |

```prisma
@@index([tenantId, status, availableAt])
@@index([tenantId, aggregateType, aggregateId])
@@map("outbox_events")
```

## 3. Enums hiện tại

```prisma
enum TenantStatus {
  ACTIVE
  SUSPENDED
}
```

```prisma
enum SubscriptionStatus {
  ACTIVE
  EXPIRED
  CANCELLED
}
```

```prisma
enum UserStatus {
  ACTIVE
  LOCKED
  PENDING
}
```

```prisma
enum UserTokenType {
  EMAIL_VERIFY
  PASSWORD_RESET
  INVITATION
}
```

```prisma
enum WebhookEndpointStatus {
  UNVERIFIED
  HEALTHY
  FAILED
}
```

```prisma
enum WebhookDeliveryStatus {
  PENDING
  DELIVERED
  FAILED
  EXHAUSTED
}
```

```prisma
enum ApiKeyStatus {
  ACTIVE
  REVOKED
}
```

```prisma
enum DeploymentEnvironment {
  SANDBOX
  PRODUCTION
}
```

```prisma
enum IntegrationAuthType {
  API_KEY
  BASIC
  OAUTH2
}
```

```prisma
enum IntegrationConnectionStatus {
  UNVERIFIED
  CONNECTED
  FAILED
  REVOKED
}
```

```prisma
enum WarehouseStatus {
  ACTIVE
  INACTIVE
}
```

```prisma
enum AdminDivisionType {
  PROVINCE
  DISTRICT
  WARD
}
```

```prisma
enum TransportMode {
  ROAD
  AIR
  SEA
  MULTIMODAL
}
```

```prisma
enum CarrierCredentialAuthType {
  API_TOKEN
  BASIC
  OAUTH2
}
```

```prisma
enum CarrierCredentialStatus {
  UNVERIFIED
  CONNECTED
  FAILED
}
```

```prisma
enum InventoryReservationStatus {
  ACTIVE
  RELEASED
  CONSUMED
  EXPIRED
}
```

```prisma
enum InventoryTransactionType {
  IN
  OUT
  ADJUST
  RESERVE
  RELEASE
  RETURN
}
```

```prisma
enum ShippingFeePayer {
  SENDER
  RECIPIENT
}
```

```prisma
enum OrderStatus {
  RECEIVED
  MANUAL_REVIEW
  ALLOCATING
  ALLOCATED
  DISPATCHED
  IN_TRANSIT
  PARTIALLY_DELIVERED
  DELIVERED
  RETURNED
  CANCELLED
  FAILED
}
```

```prisma
enum FulfillmentOrderStatus {
  CREATED
  STOCK_RESERVED
  RATED
  DISPATCHED
  ALLOCATION_FAILED
  DISPATCH_FAILED
  CANCELLED
}
```

```prisma
enum DispatchAttemptOutcome {
  SUCCESS
  TIMEOUT
  HTTP_ERROR
  VALIDATION_ERROR
  CIRCUIT_OPEN
}
```

```prisma
enum ReconciliationBatchStatus {
  PROCESSING
  COMPLETED
  CANCELLED
}
```

```prisma
enum ReconciliationMatchStatus {
  AUTO_MATCHED
  NOT_FOUND
}
```

```prisma
enum DisputeTicketStatus {
  OPEN
  IN_PROGRESS
  RESOLVED
  REJECTED
}
```

```prisma
enum DisputeTicketItemStatus {
  PENDING
  ACCEPTED
  PARTIALLY_ACCEPTED
  REJECTED
}
```

```prisma
enum JobExecutionStatus {
  RUNNING
  COMPLETED
  FAILED
  DLQ
}
```

```prisma
enum NotificationStatus {
  PENDING
  SENT
  FAILED
}
```

```prisma
enum OutboxStatus {
  PENDING
  PUBLISHED
  FAILED
}
```

## 4. Những chi tiết ngoài Prisma cần đọc

- Active role/warehouse grant partial unique indexes trong migration `20260930120000` và `20260918120000`; owner SELECT-only được harden ở `20260930120100`.
- `users_email_active_unique` unique global lower(email) vẫn tồn tại cùng `users_tenant_id_email_lower_key`; migration sau chỉ DROP index tên khác. Không ghi email unique theo seller đơn thuần.
- `user_tokens` và `refresh_tokens` có dual owner CHECK/RLS trong migrations. `raw_token` invitation còn là field nullable hiện có; cần review secret persistence ở implementation, không ghi rằng DB tuyệt đối chỉ có hash.
- Nhiều FK vẫn chỉ dùng entity ID; tenant consistency trong target yêu cầu composite FK/explicit validated scope. Đừng suy RLS đã bảo vệ FK cross-seller.
- Mongo source hiện có `audit-log.schema.ts`, `carrier-api-log.schema.ts`, `tracking-webhook-raw.schema.ts`. Scan/inference collection là đề xuất ORCA, chưa hiện thực.
- Helper hiện có: withTenant/current_tenant; withPlatformAdmin/is_platform_admin; withPlatformUser/platform_user. Actor/action/warehouse context đầy đủ vẫn là target.
