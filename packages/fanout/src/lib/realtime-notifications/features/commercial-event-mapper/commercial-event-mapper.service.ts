import { Injectable } from '@nestjs/common';

import type { RealtimeCategory, RealtimeSeverity } from '@orca/shared';

import type {
  EventMappingOutput,
  MappedNotificationIntent,
  RealtimeEventMapperPort,
  RealtimeMapperInput,
} from '../../shared';

import {
  COMMERCIAL_REALTIME_TOPICS,
  COMMERCIAL_REALTIME_TOPIC_SET,
  SYNC_AREAS,
} from './commercial-event-mapper.constants';
import {
  EMPTY_MAPPING_OUTPUT,
  type PlatformRoleCode,
  type TenantRoleCode,
  type UiSyncSpec,
  buildNotificationIntent,
  extractPayloadData,
  extractScalarParams,
  finiteNumber,
  firstString,
  nonEmptyString,
  platformTarget,
  primitiveValue,
  readUpperStatus,
  resolveWarehouseCount,
  resolveWarehouseId,
  tenantTarget,
} from './commercial-event-mapper.helpers';

const SELLER_BOTH: readonly TenantRoleCode[] = ['SELLER_OWNER', 'SELLER_STAFF'];
const SELLER_OWNER_ONLY: readonly TenantRoleCode[] = ['SELLER_OWNER'];

interface PayoutRule {
  readonly sellerSeverity: RealtimeSeverity;
  readonly accountantSeverity: RealtimeSeverity | null;
  readonly defaultStatus: string;
}

const PAYOUT_RULES: Readonly<Record<string, PayoutRule>> = {
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_SENT]: {
    sellerSeverity: 'INFO',
    accountantSeverity: null,
    defaultStatus: 'SENT',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_CONFIRMED]: {
    sellerSeverity: 'SUCCESS',
    accountantSeverity: 'SUCCESS',
    defaultStatus: 'CONFIRMED',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_DISPUTED]: {
    sellerSeverity: 'WARNING',
    accountantSeverity: 'WARNING',
    defaultStatus: 'DISPUTED',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_LINE_DISPUTED]: {
    sellerSeverity: 'WARNING',
    accountantSeverity: 'WARNING',
    defaultStatus: 'DISPUTED',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_RESOLVED]: {
    sellerSeverity: 'INFO',
    accountantSeverity: 'INFO',
    defaultStatus: 'RESOLVED',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_REVIEWED]: {
    sellerSeverity: 'INFO',
    accountantSeverity: 'INFO',
    defaultStatus: 'REVIEWED',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_APPROVED]: {
    sellerSeverity: 'SUCCESS',
    accountantSeverity: 'INFO',
    defaultStatus: 'APPROVED',
  },
  [COMMERCIAL_REALTIME_TOPICS.PAYOUT_PAID]: {
    sellerSeverity: 'SUCCESS',
    accountantSeverity: 'SUCCESS',
    defaultStatus: 'PAID',
  },
};

/**
 * Maps Commercial (Flow 10 Zero-Reload), Daily Inventory (Flow 4),
 * Orders/Webhooks (Flow 5), Carriers/Rates (Flow 8), AI Forecast (Flow 9),
 * and Cross-Role Operational events into scoped realtime notifications and UI syncs.
 */
@Injectable()
export class CommercialEventMapperService implements RealtimeEventMapperPort {
  supports(topic: string): boolean {
    return COMMERCIAL_REALTIME_TOPIC_SET.has(topic);
  }

  map(input: RealtimeMapperInput): EventMappingOutput {
    if (!this.supports(input.topic)) {
      return EMPTY_MAPPING_OUTPUT;
    }

    const data = extractPayloadData(input.payload);
    const tenantId = nonEmptyString(input.tenantId);
    const warehouseId = resolveWarehouseId(input, data);

    const notifications = this.routeTopic(input, data, tenantId, warehouseId);
    if (notifications.length === 0) {
      return EMPTY_MAPPING_OUTPUT;
    }

    return {
      notifications,
      uiSyncs: [],
    };
  }

  private routeTopic(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    switch (input.topic) {
      // Flow 4 — Daily Inventory
      case COMMERCIAL_REALTIME_TOPICS.STOCK_LOW:
      case COMMERCIAL_REALTIME_TOPICS.INVENTORY_LOW_STOCK:
      case COMMERCIAL_REALTIME_TOPICS.LOT_NEAR_EXPIRY:
        return this.mapInventoryFlow(input, data, tenantId, warehouseId);

      // Flow 5 — Sheets, Order Exceptions, Webhooks
      case COMMERCIAL_REALTIME_TOPICS.ORDERS_SHEET_SYNC_FAILED:
      case COMMERCIAL_REALTIME_TOPICS.ORDER_ON_HOLD:
      case COMMERCIAL_REALTIME_TOPICS.ORDER_BACKORDER:
      case COMMERCIAL_REALTIME_TOPICS.ORDER_EXCEPTION_CORRECTED:
      case COMMERCIAL_REALTIME_TOPICS.WEBHOOK_ENDPOINT_EXHAUSTED:
        return this.mapOrdersWebhookFlow(input, data, tenantId, warehouseId);

      // Flow 8 — Carriers & Rates
      case COMMERCIAL_REALTIME_TOPICS.CARRIER_HEALTH_CHANGED:
      case COMMERCIAL_REALTIME_TOPICS.RATE_COLLECTION_COMPLETED:
      case COMMERCIAL_REALTIME_TOPICS.RATE_CHANGE_ALERT_CREATED:
        return this.mapCarriersRatesFlow(input, data, warehouseId);

      // Flow 9 — AI Forecast
      case COMMERCIAL_REALTIME_TOPICS.AI_FORECAST_COMPLETED:
      case COMMERCIAL_REALTIME_TOPICS.AI_FORECAST_FAILED:
        return this.mapForecastFlow(input, data, tenantId);

      // Flow 10 — Commercial, SignNow, SePay, Invoices, Payouts
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CUSTOM_INQUIRY_SUBMITTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CUSTOM_CONTRACT_OFFERED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SIGNING_REQUESTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CONTRACT_SIGNED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SIGNING_DECLINED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PAYMENT_POSTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_BANK_RECEIPT_POSTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_MOCK_PAYMENT_POSTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SERVICE_ACTIVATED:
      case COMMERCIAL_REALTIME_TOPICS.SEPAY_UNMATCHED_RECEIVED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_REQUESTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_SCHEDULED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_REJECTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_APPLIED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SERVICE_STATUS_CHANGED:
      case COMMERCIAL_REALTIME_TOPICS.TENANT_STATUS_CHANGED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CLOSURE_REQUESTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CONTRACT_CLOSED:
      case COMMERCIAL_REALTIME_TOPICS.INVOICE_ISSUED:
      case COMMERCIAL_REALTIME_TOPICS.INVOICE_DUE_SOON:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_SENT:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_CONFIRMED:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_DISPUTED:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_LINE_DISPUTED:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_RESOLVED:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_REVIEWED:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_APPROVED:
      case COMMERCIAL_REALTIME_TOPICS.PAYOUT_PAID:
        return this.mapCommercialFlow(input, data, tenantId);

      // Cross-Role — Returns
      case COMMERCIAL_REALTIME_TOPICS.RETURN_REQUESTED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_REVERSE_REQUESTED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_REVERSE_AUTHORIZED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_AUTHORIZED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_ARRIVED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_INSPECTED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_REVIEWED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_RESTOCKED:
        return this.mapReturnFlow(input, data, tenantId, warehouseId);

      // Cross-Role — Claims
      case COMMERCIAL_REALTIME_TOPICS.CLAIM_OPENED:
      case COMMERCIAL_REALTIME_TOPICS.CLAIM_EVIDENCE_SUBMITTED:
      case COMMERCIAL_REALTIME_TOPICS.CLAIM_INVESTIGATED:
      case COMMERCIAL_REALTIME_TOPICS.CLAIM_DECIDED:
      case COMMERCIAL_REALTIME_TOPICS.CLAIM_CREDIT_POSTED:
        return this.mapClaimFlow(input, data, tenantId, warehouseId);

      // Cross-Role — Cycle Counts
      case COMMERCIAL_REALTIME_TOPICS.COUNT_ASSIGNED:
      case COMMERCIAL_REALTIME_TOPICS.COUNT_OBSERVED:
      case COMMERCIAL_REALTIME_TOPICS.COUNT_RECOUNT_REQUESTED:
        return this.mapCountFlow(input, data, warehouseId);

      // Cross-Role — Disposals
      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_REQUESTED:
      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_REVIEWED:
      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_REVOKED:
      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_EXECUTED:
        return this.mapDisposalFlow(input, data, tenantId, warehouseId);

      // Cross-Role — Recalls
      case COMMERCIAL_REALTIME_TOPICS.LOT_RECALLED:
      case COMMERCIAL_REALTIME_TOPICS.RECALL_CUSTOMER_NOTIFICATION:
        return this.mapRecallFlow(input, data, tenantId, warehouseId);

      // Cross-Role — Warehouse Assignments
      case COMMERCIAL_REALTIME_TOPICS.PLATFORM_USER_WAREHOUSES_ASSIGNED:
        return this.mapWarehouseAssignmentFlow(input, data);

      default:
        return [];
    }
  }

  private mapInventoryFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);

    if (
      input.topic === COMMERCIAL_REALTIME_TOPICS.STOCK_LOW ||
      input.topic === COMMERCIAL_REALTIME_TOPICS.INVENTORY_LOW_STOCK
    ) {
      const resourceId = firstString(data, ['productId', 'alertId', 'stockId']);
      this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
        category: 'INVENTORY',
        severity: 'WARNING',
        targetPath: '/inventory',
        resourceType: 'inventory_stock',
        resourceId,
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.INVENTORY_STOCKS],
          status: readUpperStatus(data) ?? 'LOW_STOCK',
        },
      });
      return intents;
    }

    const status = readUpperStatus(data, ['status', 'level']) ?? 'NEAR_EXPIRY';
    const sellerSeverity: RealtimeSeverity =
      status === 'NEAR_EXPIRY_LOCKED' || status === 'EXPIRED'
        ? 'CRITICAL'
        : 'WARNING';
    const resourceId = firstString(data, ['lotId', 'productId', 'alertId']);
    const expirySync: UiSyncSpec = {
      syncAreas: [SYNC_AREAS.INVENTORY_EXPIRY, SYNC_AREAS.INVENTORY_STOCKS],
      status,
    };

    this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
      category: 'INVENTORY',
      severity: sellerSeverity,
      targetPath: '/inventory',
      resourceType: 'product_lot',
      resourceId,
      params: { ...params, status },
      uiSync: expirySync,
    });

    if (status === 'EXPIRED' && warehouseId) {
      this.pushPlatformRole(intents, input, 'WAREHOUSE_MANAGER', warehouseId, {
        category: 'INVENTORY',
        severity: 'CRITICAL',
        targetPath: '/warehouse/inventory',
        resourceType: 'product_lot',
        resourceId,
        params: { ...params, status },
        uiSync: expirySync,
      });
    }

    return intents;
  }

  private mapOrdersWebhookFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.ORDERS_SHEET_SYNC_FAILED) {
      this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
        category: 'ORDER',
        severity: 'CRITICAL',
        targetPath: '/orders',
        resourceType: 'sheet_sync',
        resourceId: firstString(data, ['syncId', 'jobId', 'sheetId']),
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.OUTBOUND_ORDERS],
          status: readUpperStatus(data) ?? 'FAILED',
        },
      });
      return intents;
    }

    if (
      input.topic === COMMERCIAL_REALTIME_TOPICS.ORDER_ON_HOLD ||
      input.topic === COMMERCIAL_REALTIME_TOPICS.ORDER_BACKORDER
    ) {
      const defaultStatus =
        input.topic === COMMERCIAL_REALTIME_TOPICS.ORDER_ON_HOLD
          ? 'ON_HOLD'
          : 'BACKORDER';
      this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
        category: 'ORDER',
        severity: 'WARNING',
        targetPath: '/orders',
        resourceType: 'order',
        resourceId: firstString(data, ['orderId', 'resourceId']),
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.OUTBOUND_ORDERS],
          status: readUpperStatus(data) ?? defaultStatus,
        },
      });
      return intents;
    }

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.ORDER_EXCEPTION_CORRECTED) {
      const resourceId = firstString(data, ['orderId', 'resourceId']);
      const status = readUpperStatus(data) ?? 'CORRECTED';
      this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
        category: 'ORDER',
        severity: 'INFO',
        targetPath: '/orders',
        resourceType: 'order',
        resourceId,
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.OUTBOUND_ORDERS],
          status,
        },
      });
      if (warehouseId) {
        this.pushPlatformRole(
          intents,
          input,
          'WAREHOUSE_MANAGER',
          warehouseId,
          {
            category: 'ORDER',
            severity: 'INFO',
            targetPath: '/warehouse/picking',
            resourceType: 'order',
            resourceId,
            params,
            uiSync: {
              syncAreas: [SYNC_AREAS.OUTBOUND_PICKING],
              status,
            },
          },
        );
      }
      return intents;
    }

    // webhook.endpoint_exhausted
    const endpointId = firstString(data, ['endpointId', 'webhookId', 'id']);
    this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
      category: 'SYSTEM',
      severity: 'CRITICAL',
      targetPath: '/settings/webhooks',
      resourceType: 'webhook_endpoint',
      resourceId: endpointId,
      params,
    });
    this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
      category: 'SYSTEM',
      severity: 'WARNING',
      targetPath: '/admin/webhooks',
      resourceType: 'webhook_endpoint',
      resourceId: endpointId,
      params: tenantId ? { ...params, tenantId } : params,
    });
    return intents;
  }

  private mapCarriersRatesFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.CARRIER_HEALTH_CHANGED) {
      const previousStatus =
        nonEmptyString(data['previousStatus'])?.toUpperCase() ?? null;
      const status = nonEmptyString(data['status'])?.toUpperCase() ?? null;
      if (!previousStatus || !status || previousStatus === status) {
        return intents;
      }

      const severity = this.resolveCarrierHealthSeverity(status);
      const resourceId = firstString(data, ['carrierId', 'carrierCode']);
      const healthParams = { ...params, previousStatus, status };

      this.pushPlatformRole(intents, input, 'OPS_DISPATCHER', warehouseId, {
        category: 'SHIPMENT',
        severity,
        targetPath: '/shipments',
        resourceType: 'carrier',
        resourceId,
        params: healthParams,
      });
      this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
        category: 'SHIPMENT',
        severity,
        targetPath: '/admin/health',
        resourceType: 'carrier',
        resourceId,
        params: healthParams,
      });
      return intents;
    }

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.RATE_COLLECTION_COMPLETED) {
      const status = readUpperStatus(data);
      const failedCount =
        finiteNumber(data['failedCount']) ??
        finiteNumber(data['errorCount']) ??
        0;
      const isWarning =
        data['hasErrors'] === true ||
        failedCount > 0 ||
        (status !== null &&
          ['PARTIAL', 'WARNING', 'DEGRADED', 'FAILED'].includes(status));

      this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
        category: 'SHIPMENT',
        severity: isWarning ? 'WARNING' : 'SUCCESS',
        targetPath: '/admin/rates',
        resourceType: 'rate_collection',
        resourceId: firstString(data, ['collectionId', 'runId', 'jobId']),
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.RATES_COLLECTION],
          status: status ?? (isWarning ? 'PARTIAL' : 'COMPLETED'),
        },
      });
      return intents;
    }

    // rate.change_alert_created
    this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
      category: 'SHIPMENT',
      severity: 'WARNING',
      targetPath: '/admin/rates',
      resourceType: 'rate_alert',
      resourceId: firstString(data, ['alertId', 'rateCardId', 'carrierId']),
      params,
      uiSync: {
        syncAreas: [SYNC_AREAS.RATES_COLLECTION],
        status: readUpperStatus(data) ?? 'ALERT_CREATED',
      },
    });
    return intents;
  }

  private resolveCarrierHealthSeverity(status: string): RealtimeSeverity {
    if (status === 'OPEN' || status === 'DOWN' || status === 'UNHEALTHY') {
      return 'CRITICAL';
    }
    if (status === 'HALF_OPEN' || status === 'DEGRADED') {
      return 'WARNING';
    }
    if (status === 'CLOSED' || status === 'HEALTHY') {
      return 'SUCCESS';
    }
    return 'INFO';
  }

  private mapForecastFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const completed =
      input.topic === COMMERCIAL_REALTIME_TOPICS.AI_FORECAST_COMPLETED;

    this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
      category: 'INVENTORY',
      severity: completed ? 'SUCCESS' : 'WARNING',
      targetPath: '/analytics/forecast',
      resourceType: 'demand_forecast',
      resourceId: firstString(data, ['runId', 'forecastId', 'productId']),
      params: extractScalarParams(data),
      uiSync: {
        syncAreas: [SYNC_AREAS.FORECAST_DEMAND],
        status: readUpperStatus(data) ?? (completed ? 'COMPLETED' : 'FAILED'),
      },
    });
    return intents;
  }

  private mapCommercialFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);

    switch (input.topic) {
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CUSTOM_INQUIRY_SUBMITTED:
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'COMMERCIAL',
          severity: 'INFO',
          targetPath: '/admin/tenants',
          resourceType: 'custom_inquiry',
          resourceId: firstString(data, ['inquiryId']) ?? tenantId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'INQUIRY_SUBMITTED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CUSTOM_CONTRACT_OFFERED:
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'INFO',
          targetPath: '/onboarding',
          resourceType: 'contract',
          resourceId: firstString(data, ['contractId', 'offerId']),
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'OFFERED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SIGNING_REQUESTED:
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'INFO',
          targetPath: '/onboarding',
          resourceType: 'contract',
          resourceId: firstString(data, ['contractId', 'requestId']),
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'SIGNING_REQUESTED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CONTRACT_SIGNED: {
        const contractId = firstString(data, ['contractId', 'requestId']);
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'SUCCESS',
          targetPath: '/onboarding',
          resourceType: 'contract',
          resourceId: contractId,
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
            ],
            status: 'SIGNED',
            meta: { shouldCloseSigningModal: true },
          },
        });
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'COMMERCIAL',
          severity: 'INFO',
          targetPath: '/admin/tenants',
          resourceType: 'contract',
          resourceId: contractId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'SIGNED',
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SIGNING_DECLINED: {
        const contractId = firstString(data, ['contractId', 'requestId']);
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'WARNING',
          targetPath: '/onboarding',
          resourceType: 'contract',
          resourceId: contractId,
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'DECLINED',
          },
        });
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'COMMERCIAL',
          severity: 'WARNING',
          targetPath: '/admin/tenants',
          resourceType: 'contract',
          resourceId: contractId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'DECLINED',
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PAYMENT_POSTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_BANK_RECEIPT_POSTED:
      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_MOCK_PAYMENT_POSTED: {
        const invoiceNumber = firstString(data, ['invoiceNumber', 'invoiceNo']);
        const amountVnd =
          primitiveValue(data['amountVnd'] ?? data['amount']) ?? null;
        const receiptId = firstString(data, ['receiptId']);
        const resourceId =
          firstString(data, ['invoiceId', 'receiptId', 'contractId']) ?? null;

        const paymentParams = {
          ...params,
          invoiceNumber,
          amountVnd,
          receiptId,
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'FINANCE',
          severity: 'SUCCESS',
          targetPath: '/billing',
          resourceType: 'invoice',
          resourceId,
          params: paymentParams,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
              SYNC_AREAS.COMMERCIAL_UNMATCHED,
            ],
            status: 'POSTED',
            meta: { invoiceNumber, amountVnd, receiptId },
          },
        });
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'FINANCE',
          severity: 'INFO',
          targetPath: '/reconciliation',
          resourceType: 'invoice',
          resourceId,
          params: tenantId ? { ...paymentParams, tenantId } : paymentParams,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_UNMATCHED],
            status: 'POSTED',
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SERVICE_ACTIVATED: {
        const contractId = firstString(data, ['contractId']);
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'SUCCESS',
          targetPath: '/billing',
          resourceType: 'tenant',
          resourceId: tenantId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
              SYNC_AREAS.AUTH_PROFILE,
            ],
            status: 'ACTIVE',
            meta: { refreshProfile: true },
          },
        });
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'COMMERCIAL',
          severity: 'SUCCESS',
          targetPath: '/admin/tenants',
          resourceType: 'tenant',
          resourceId: tenantId ?? contractId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'ACTIVE',
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.SEPAY_UNMATCHED_RECEIVED:
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'FINANCE',
          severity: 'WARNING',
          targetPath: '/reconciliation',
          resourceType: 'payment_notification',
          resourceId: firstString(data, [
            'notificationId',
            'transactionId',
            'externalRef',
          ]),
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_UNMATCHED],
            status: readUpperStatus(data) ?? 'UNMATCHED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_REQUESTED:
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'COMMERCIAL',
          severity: 'INFO',
          targetPath: '/admin/tenants',
          resourceType: 'plan_change',
          resourceId: firstString(data, ['changeId', 'contractId']),
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'REQUESTED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_SCHEDULED:
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'INFO',
          targetPath: '/billing',
          resourceType: 'plan_change',
          resourceId: firstString(data, ['changeId', 'contractId']),
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
            ],
            status: 'SCHEDULED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_REJECTED:
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'WARNING',
          targetPath: '/billing',
          resourceType: 'plan_change',
          resourceId: firstString(data, ['changeId', 'contractId']),
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
            ],
            status: 'REJECTED',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PLAN_CHANGE_APPLIED:
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'SUCCESS',
          targetPath: '/billing',
          resourceType: 'plan_change',
          resourceId: firstString(data, ['changeId', 'contractId']),
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
              SYNC_AREAS.AUTH_PROFILE,
            ],
            status: 'APPLIED',
            meta: { refreshProfile: true },
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SERVICE_STATUS_CHANGED: {
        const status = readUpperStatus(data);
        const severity: RealtimeSeverity =
          status === 'CLOSED' || status === 'TERMINATED' || status === 'REVOKED'
            ? 'CRITICAL'
            : status === 'SUSPENDED' || status === 'PAUSED' || status === 'HOLD'
              ? 'WARNING'
              : 'SUCCESS';
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity,
          targetPath: '/billing',
          resourceType: 'tenant',
          resourceId: tenantId,
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.AUTH_PROFILE,
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
              SYNC_AREAS.COMMERCIAL_BILLING,
            ],
            status,
            meta: { refreshProfile: true },
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.TENANT_STATUS_CHANGED: {
        const status = readUpperStatus(data);
        const severity: RealtimeSeverity =
          status === 'CLOSED' ||
          status === 'TERMINATED' ||
          status === 'LOCKED' ||
          status === 'BANNED'
            ? 'CRITICAL'
            : status === 'SUSPENDED' ||
                status === 'INACTIVE' ||
                status === 'RESTRICTED' ||
                status === 'WARNING'
              ? 'WARNING'
              : 'INFO';
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity,
          targetPath: '/billing',
          resourceType: 'tenant',
          resourceId: tenantId,
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.AUTH_PROFILE],
            status,
            meta: { refreshProfile: true },
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CLOSURE_REQUESTED:
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'COMMERCIAL',
          severity: 'WARNING',
          targetPath: '/admin/tenants',
          resourceType: 'contract',
          resourceId: firstString(data, ['contractId']) ?? tenantId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_ONBOARDING],
            status: 'TERMINATING',
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CONTRACT_CLOSED:
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'COMMERCIAL',
          severity: 'WARNING',
          targetPath: '/billing',
          resourceType: 'contract',
          resourceId: firstString(data, ['contractId']) ?? tenantId,
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.AUTH_PROFILE,
              SYNC_AREAS.COMMERCIAL_ONBOARDING,
            ],
            status: 'CLOSED',
            meta: { refreshProfile: true },
          },
        });
        return intents;

      case COMMERCIAL_REALTIME_TOPICS.INVOICE_ISSUED:
      case COMMERCIAL_REALTIME_TOPICS.INVOICE_DUE_SOON: {
        const dueSoon =
          input.topic === COMMERCIAL_REALTIME_TOPICS.INVOICE_DUE_SOON;
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'FINANCE',
          severity: dueSoon ? 'WARNING' : 'INFO',
          targetPath: '/billing',
          resourceType: 'invoice',
          resourceId: firstString(data, ['invoiceId', 'resourceId']),
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COMMERCIAL_BILLING],
            status: readUpperStatus(data) ?? (dueSoon ? 'DUE_SOON' : 'ISSUED'),
          },
        });
        return intents;
      }

      default: {
        const rule = PAYOUT_RULES[input.topic];
        if (!rule) {
          return intents;
        }
        const resourceId = firstString(data, [
          'statementId',
          'payoutId',
          'resourceId',
        ]);
        const status = readUpperStatus(data) ?? rule.defaultStatus;
        const payoutSync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.COMMERCIAL_BILLING],
          status,
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'FINANCE',
          severity: rule.sellerSeverity,
          targetPath: '/billing',
          resourceType: 'payout_statement',
          resourceId,
          params,
          uiSync: payoutSync,
        });
        if (rule.accountantSeverity) {
          this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
            category: 'FINANCE',
            severity: rule.accountantSeverity,
            targetPath: '/reconciliation',
            resourceType: 'payout_statement',
            resourceId,
            params: tenantId ? { ...params, tenantId } : params,
            uiSync: payoutSync,
          });
        }
        return intents;
      }
    }
  }

  private mapReturnFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);
    const resourceId = firstString(data, ['returnOrderId', 'returnId', 'id']);
    const decision = readUpperStatus(data, ['decision', 'status']);

    switch (input.topic) {
      case COMMERCIAL_REALTIME_TOPICS.RETURN_REQUESTED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.RETURNS_LIST],
          status: 'REQUESTED',
        };
        this.pushPlatformRole(intents, input, 'OPS_DISPATCHER', warehouseId, {
          category: 'INBOUND',
          severity: 'INFO',
          targetPath: '/shipments',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INBOUND',
              severity: 'INFO',
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity: 'INFO',
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.RETURN_REVERSE_REQUESTED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.RETURNS_LIST],
          status: 'REVERSE_REQUESTED',
        };
        this.pushPlatformRole(intents, input, 'OPS_DISPATCHER', warehouseId, {
          category: 'INBOUND',
          severity: 'INFO',
          targetPath: '/shipments',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity: 'INFO',
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.RETURN_REVERSE_AUTHORIZED:
      case COMMERCIAL_REALTIME_TOPICS.RETURN_AUTHORIZED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.RETURNS_LIST],
          status: 'AUTHORIZED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity: 'SUCCESS',
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INBOUND',
              severity: 'INFO',
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: sync,
            },
          );
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_STAFF',
            warehouseId,
            {
              category: 'INBOUND',
              severity: 'INFO',
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.RETURN_ARRIVED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.RETURNS_LIST],
          status: 'ARRIVED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity: 'INFO',
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INBOUND',
              severity: 'INFO',
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.RETURN_INSPECTED: {
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INBOUND',
              severity: 'INFO',
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: {
                syncAreas: [SYNC_AREAS.RETURNS_LIST],
                status: 'REVIEW_PENDING',
              },
            },
          );
        }
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity: 'INFO',
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.RETURNS_LIST],
            status: 'INSPECTED',
          },
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.RETURN_REVIEWED: {
        const isRejected = decision === 'REJECT' || decision === 'REJECTED';
        const severity: RealtimeSeverity = isRejected ? 'WARNING' : 'INFO';
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.RETURNS_LIST],
          status: decision ?? 'REVIEWED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity,
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_STAFF',
            warehouseId,
            {
              category: 'INBOUND',
              severity,
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.RETURN_RESTOCKED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.RETURNS_LIST, SYNC_AREAS.INVENTORY_STOCKS],
          status: 'RESTOCKED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INBOUND',
          severity: 'SUCCESS',
          targetPath: '/returns',
          resourceType: 'return_order',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INBOUND',
              severity: 'SUCCESS',
              targetPath: '/warehouse/returns',
              resourceType: 'return_order',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      default:
        return intents;
    }
  }

  private mapClaimFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);
    const claimId = firstString(data, ['claimId', 'id']);
    const sellerPath = claimId ? `/claims/${claimId}` : '/claims';
    const decision = readUpperStatus(data, ['decision', 'status']);

    switch (input.topic) {
      case COMMERCIAL_REALTIME_TOPICS.CLAIM_OPENED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.CLAIMS_DETAIL],
          status: 'OPENED',
        };
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'CLAIM',
              severity: 'WARNING',
              targetPath: '/warehouse/claim-evidence',
              resourceType: 'claim',
              resourceId: claimId,
              params,
              uiSync: sync,
            },
          );
        }
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.CLAIM_EVIDENCE_SUBMITTED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.CLAIMS_DETAIL],
          status: 'EVIDENCE_SUBMITTED',
        };
        this.pushPlatformRole(intents, input, 'ORCA_ADMIN', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.CLAIM_INVESTIGATED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.CLAIMS_DETAIL],
          status: 'INVESTIGATED',
        };
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.CLAIM_DECIDED: {
        const rejected = decision === 'REJECT' || decision === 'REJECTED';
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.CLAIMS_DETAIL],
          status: decision ?? 'DECIDED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'CLAIM',
          severity: rejected ? 'WARNING' : 'SUCCESS',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'CLAIM',
              severity: 'INFO',
              targetPath: '/warehouse/claim-evidence',
              resourceType: 'claim',
              resourceId: claimId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.CLAIM_CREDIT_POSTED: {
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'CLAIM',
          severity: 'SUCCESS',
          targetPath: sellerPath,
          resourceType: 'claim',
          resourceId: claimId,
          params,
          uiSync: {
            syncAreas: [
              SYNC_AREAS.CLAIMS_DETAIL,
              SYNC_AREAS.COMMERCIAL_BILLING,
            ],
            status: 'CREDIT_POSTED',
          },
        });
        this.pushPlatformRole(intents, input, 'ORCA_ACCOUNTANT', null, {
          category: 'CLAIM',
          severity: 'INFO',
          targetPath: '/reconciliation',
          resourceType: 'claim',
          resourceId: claimId,
          params: tenantId ? { ...params, tenantId } : params,
          uiSync: {
            syncAreas: [SYNC_AREAS.CLAIMS_DETAIL],
            status: 'CREDIT_POSTED',
          },
        });
        return intents;
      }

      default:
        return intents;
    }
  }

  private mapCountFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    if (!warehouseId) {
      return [];
    }

    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);
    const resourceId = firstString(data, ['countId', 'taskId', 'id']);
    const recipientUserId =
      nonEmptyString(input.recipientUserId) ??
      firstString(data, ['recipientUserId', 'assignedToUserId']);

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.COUNT_ASSIGNED) {
      this.pushPlatformRole(
        intents,
        input,
        'WAREHOUSE_STAFF',
        warehouseId,
        {
          category: 'INVENTORY',
          severity: 'INFO',
          targetPath: '/warehouse/counts',
          resourceType: 'cycle_count',
          resourceId,
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.COUNTS_LIST],
            status: 'ASSIGNED',
          },
        },
        recipientUserId,
      );
      return intents;
    }

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.COUNT_OBSERVED) {
      const hasVariance =
        data['hasVariance'] === true ||
        (finiteNumber(data['varianceQty']) ?? 0) !== 0;
      this.pushPlatformRole(intents, input, 'WAREHOUSE_MANAGER', warehouseId, {
        category: 'INVENTORY',
        severity: hasVariance ? 'WARNING' : 'INFO',
        targetPath: '/warehouse/counts',
        resourceType: 'cycle_count',
        resourceId,
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.COUNTS_LIST],
          status: 'OBSERVED',
        },
      });
      return intents;
    }

    // count.recount_requested
    this.pushPlatformRole(
      intents,
      input,
      'WAREHOUSE_STAFF',
      warehouseId,
      {
        category: 'INVENTORY',
        severity: 'WARNING',
        targetPath: '/warehouse/counts',
        resourceType: 'cycle_count',
        resourceId,
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.COUNTS_LIST],
          status: 'RECOUNT_REQUESTED',
        },
      },
      recipientUserId,
    );
    return intents;
  }

  private mapDisposalFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);
    const resourceId = firstString(data, ['disposalId', 'requestId', 'id']);
    const decision = readUpperStatus(data, ['decision', 'status']);

    switch (input.topic) {
      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_REQUESTED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.DISPOSALS_LIST],
          status: 'REQUESTED',
        };
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INVENTORY',
              severity: 'WARNING',
              targetPath: '/warehouse/inventory-workflows',
              resourceType: 'disposal',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'INVENTORY',
          severity: 'INFO',
          targetPath: '/inventory/workflows',
          resourceType: 'disposal',
          resourceId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_REVIEWED: {
        const rejected = decision === 'REJECT' || decision === 'REJECTED';
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.DISPOSALS_LIST],
          status: decision ?? 'REVIEWED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INVENTORY',
          severity: rejected ? 'WARNING' : 'SUCCESS',
          targetPath: '/inventory/workflows',
          resourceType: 'disposal',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_STAFF',
            warehouseId,
            {
              category: 'INVENTORY',
              severity: rejected ? 'WARNING' : 'INFO',
              targetPath: '/warehouse/inventory-workflows',
              resourceType: 'disposal',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_REVOKED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.DISPOSALS_LIST],
          status: 'REVOKED',
        };
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INVENTORY',
              severity: 'WARNING',
              targetPath: '/warehouse/inventory-workflows',
              resourceType: 'disposal',
              resourceId,
              params,
              uiSync: sync,
            },
          );
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_STAFF',
            warehouseId,
            {
              category: 'INVENTORY',
              severity: 'WARNING',
              targetPath: '/warehouse/inventory-workflows',
              resourceType: 'disposal',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        this.pushTenantRoles(intents, input, tenantId, SELLER_OWNER_ONLY, {
          category: 'INVENTORY',
          severity: 'INFO',
          targetPath: '/inventory/workflows',
          resourceType: 'disposal',
          resourceId,
          params,
          uiSync: sync,
        });
        return intents;
      }

      case COMMERCIAL_REALTIME_TOPICS.DISPOSAL_EXECUTED: {
        const sync: UiSyncSpec = {
          syncAreas: [SYNC_AREAS.DISPOSALS_LIST, SYNC_AREAS.INVENTORY_STOCKS],
          status: 'EXECUTED',
        };
        this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
          category: 'INVENTORY',
          severity: 'INFO',
          targetPath: '/inventory/workflows',
          resourceType: 'disposal',
          resourceId,
          params,
          uiSync: sync,
        });
        if (warehouseId) {
          this.pushPlatformRole(
            intents,
            input,
            'WAREHOUSE_MANAGER',
            warehouseId,
            {
              category: 'INVENTORY',
              severity: 'SUCCESS',
              targetPath: '/warehouse/inventory-workflows',
              resourceType: 'disposal',
              resourceId,
              params,
              uiSync: sync,
            },
          );
        }
        return intents;
      }

      default:
        return intents;
    }
  }

  private mapRecallFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
    tenantId: string | null,
    warehouseId: string | null,
  ): readonly MappedNotificationIntent[] {
    const intents: MappedNotificationIntent[] = [];
    const params = extractScalarParams(data);

    if (input.topic === COMMERCIAL_REALTIME_TOPICS.LOT_RECALLED) {
      const lotId = firstString(data, ['lotId', 'id']);
      this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
        category: 'INVENTORY',
        severity: 'CRITICAL',
        targetPath: '/inventory/workflows',
        resourceType: 'product_lot',
        resourceId: lotId,
        params,
        uiSync: {
          syncAreas: [SYNC_AREAS.INVENTORY_STOCKS, SYNC_AREAS.INVENTORY_EXPIRY],
          status: 'RECALLED',
        },
      });
      if (warehouseId) {
        this.pushPlatformRole(
          intents,
          input,
          'WAREHOUSE_MANAGER',
          warehouseId,
          {
            category: 'INVENTORY',
            severity: 'CRITICAL',
            targetPath: '/warehouse/inventory-workflows',
            resourceType: 'product_lot',
            resourceId: lotId,
            params,
            uiSync: {
              syncAreas: [
                SYNC_AREAS.INVENTORY_STOCKS,
                SYNC_AREAS.INVENTORY_EXPIRY,
              ],
              status: 'RECALLED',
            },
          },
        );
        this.pushPlatformRole(intents, input, 'WAREHOUSE_STAFF', warehouseId, {
          category: 'INVENTORY',
          severity: 'CRITICAL',
          targetPath: '/warehouse/inventory-workflows',
          resourceType: 'product_lot',
          resourceId: lotId,
          params,
          uiSync: {
            syncAreas: [SYNC_AREAS.INVENTORY_STOCKS],
            status: 'RECALLED',
          },
        });
      }
      return intents;
    }

    // recall.customer_notification
    this.pushTenantRoles(intents, input, tenantId, SELLER_BOTH, {
      category: 'INVENTORY',
      severity: 'WARNING',
      targetPath: '/orders',
      resourceType: 'recall_notification',
      resourceId: firstString(data, ['parcelId', 'orderId', 'lotId']),
      params,
      uiSync: {
        syncAreas: [SYNC_AREAS.OUTBOUND_ORDERS],
        status: 'RECALL_NOTIFICATION',
      },
    });
    return intents;
  }

  private mapWarehouseAssignmentFlow(
    input: RealtimeMapperInput,
    data: Readonly<Record<string, unknown>>,
  ): readonly MappedNotificationIntent[] {
    const recipientUserId =
      nonEmptyString(input.recipientUserId) ??
      firstString(data, [
        'recipientUserId',
        'targetUserId',
        'platformUserId',
        'userId',
      ]);

    if (!recipientUserId) {
      return [];
    }

    const warehouseCount = resolveWarehouseCount(data);
    const updatedAt = nonEmptyString(data['updatedAt']);
    const params = extractScalarParams(data, {
      recipientUserId,
      ...(warehouseCount !== null ? { warehouseCount } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    });

    return [
      buildNotificationIntent(input, {
        target: platformTarget(null, null, recipientUserId),
        category: 'SYSTEM',
        severity: 'INFO',
        targetPath: '/dashboard',
        resourceType: 'platform_user',
        resourceId: recipientUserId,
        params,
        uiSync: {
          syncAreas: [
            SYNC_AREAS.WAREHOUSES_ASSIGNMENTS,
            SYNC_AREAS.AUTH_PROFILE,
          ],
          status: 'ASSIGNED',
          meta: { refreshProfile: true },
        },
      }),
    ];
  }

  private pushTenantRoles(
    intents: MappedNotificationIntent[],
    input: RealtimeMapperInput,
    tenantId: string | null,
    roles: readonly TenantRoleCode[],
    spec: {
      readonly category: RealtimeCategory;
      readonly severity: RealtimeSeverity;
      readonly targetPath: string;
      readonly resourceType: string;
      readonly resourceId: string | null;
      readonly params: Readonly<Record<string, unknown>>;
      readonly uiSync?: UiSyncSpec;
    },
  ): void {
    if (!tenantId) {
      return;
    }
    for (const role of roles) {
      intents.push(
        buildNotificationIntent(input, {
          ...spec,
          target: tenantTarget(tenantId, role),
        }),
      );
    }
  }

  private pushPlatformRole(
    intents: MappedNotificationIntent[],
    input: RealtimeMapperInput,
    role: PlatformRoleCode,
    warehouseId: string | null,
    spec: {
      readonly category: RealtimeCategory;
      readonly severity: RealtimeSeverity;
      readonly targetPath: string;
      readonly resourceType: string;
      readonly resourceId: string | null;
      readonly params: Readonly<Record<string, unknown>>;
      readonly uiSync?: UiSyncSpec;
    },
    recipientUserId: string | null = null,
  ): void {
    intents.push(
      buildNotificationIntent(input, {
        ...spec,
        target: platformTarget(role, warehouseId, recipientUserId),
      }),
    );
  }
}
