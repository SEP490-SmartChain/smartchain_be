import { Injectable } from '@nestjs/common';
import type { InventoryNotificationSetting } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { inventoryError } from '../domain/inventory-operation.errors';
import {
  InventoryNotificationSettingDto,
  type InventoryNotificationSettingView,
} from '../dto/inventory-notification-setting.dto';

const DEFAULTS = {
  expiryEnabled: true,
  lowStockEnabled: true,
  warningDays: null,
  transitDays: 0,
  bufferDays: 5,
  emailRecipient: null,
  zaloRecipient: null,
  channels: [],
};

@Injectable()
export class InventoryNotificationSettingsService {
  constructor(private readonly db: PrismaService) {}

  async sellers(context: OrcaRlsContext) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'stock_notification.read' ||
      !context.warehouseId
    )
      throw inventoryError('FORBIDDEN', 'Assigned Ops warehouse required.');
    return this.db.withOrcaContext(
      context,
      (tx) =>
        tx.$queryRaw<
          { id: string; name: string }[]
        >`SELECT * FROM public.orca_notification_sellers(${context.warehouseId}::uuid)`,
    );
  }
  async get(
    context: OrcaRlsContext,
    tenantId?: string,
  ): Promise<InventoryNotificationSettingView> {
    const scope = this.scope(context, tenantId);
    if (scope.warehouseId && scope.tenantId)
      await this.assertWarehouseTenant(
        context,
        scope.tenantId,
        scope.warehouseId,
      );
    const row = await this.db.withOrcaContext(context, (tx) =>
      tx.inventoryNotificationSetting.findUnique({
        where: {
          tenantId_scopeKey: {
            tenantId: scope.tenantId,
            scopeKey: scope.scopeKey,
          },
        },
      }),
    );
    return this.view(
      row,
      scope.tenantId,
      scope.warehouseId,
      context.actorScope === 'TENANT',
    );
  }

  async create(
    input: InventoryNotificationSettingDto,
    context: OrcaRlsContext,
  ): Promise<InventoryNotificationSettingView> {
    const scope = this.scope(context, input.tenantId);
    this.validateInput(input, context);
    if (scope.warehouseId && scope.tenantId)
      await this.assertWarehouseTenant(
        context,
        scope.tenantId,
        scope.warehouseId,
      );
    return this.db.withOrcaContext(context, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.tenantId + ':' + scope.scopeKey}, 0))`;
      const prior = await tx.inventoryNotificationSetting.findUnique({
        where: {
          tenantId_scopeKey: {
            tenantId: scope.tenantId,
            scopeKey: scope.scopeKey,
          },
        },
      });
      if (prior || input.expectedVersion !== 0)
        throw inventoryError(
          'STALE_NOTIFICATION_SETTING',
          'Notification settings changed; reload before saving.',
        );
      const row = await tx.inventoryNotificationSetting.create({
        data: {
          tenantId: scope.tenantId,
          warehouseId: scope.warehouseId,
          scopeKey: scope.scopeKey,
          expiryEnabled: input.expiryEnabled,
          lowStockEnabled: input.lowStockEnabled,
          warningDays: input.warningDays ?? null,
          transitDays: input.transitDays ?? DEFAULTS.transitDays,
          bufferDays: input.bufferDays ?? DEFAULTS.bufferDays,
          emailRecipient:
            context.actorScope === 'TENANT'
              ? (input.emailRecipient ?? null)
              : null,
          zaloRecipient:
            context.actorScope === 'TENANT'
              ? (input.zaloRecipient ?? null)
              : null,
          channels:
            context.actorScope === 'TENANT' ? (input.channels ?? []) : [],
        },
      });
      return this.view(
        row,
        scope.tenantId,
        scope.warehouseId,
        context.actorScope === 'TENANT',
      );
    });
  }

  async update(
    input: InventoryNotificationSettingDto,
    context: OrcaRlsContext,
  ): Promise<InventoryNotificationSettingView> {
    const scope = this.scope(context, input.tenantId);
    this.validateInput(input, context);
    if (scope.warehouseId && scope.tenantId)
      await this.assertWarehouseTenant(
        context,
        scope.tenantId,
        scope.warehouseId,
      );
    return this.db.withOrcaContext(context, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope.tenantId + ':' + scope.scopeKey}, 0))`;
      const prior = await tx.inventoryNotificationSetting.findUnique({
        where: {
          tenantId_scopeKey: {
            tenantId: scope.tenantId,
            scopeKey: scope.scopeKey,
          },
        },
      });
      if (!prior || prior.version !== input.expectedVersion)
        throw inventoryError(
          'STALE_NOTIFICATION_SETTING',
          'Notification settings changed; reload before saving.',
        );
      const row = await tx.inventoryNotificationSetting.update({
        where: { id: prior.id },
        data: {
          expiryEnabled: input.expiryEnabled,
          lowStockEnabled: input.lowStockEnabled,
          warningDays: input.warningDays ?? null,
          transitDays: input.transitDays ?? prior.transitDays,
          bufferDays: input.bufferDays ?? prior.bufferDays,
          ...(context.actorScope === 'TENANT'
            ? {
                emailRecipient: input.emailRecipient ?? null,
                zaloRecipient: input.zaloRecipient ?? null,
                channels: input.channels ?? [],
              }
            : {}),
          version: { increment: 1 },
        },
      });
      return this.view(
        row,
        scope.tenantId,
        scope.warehouseId,
        context.actorScope === 'TENANT',
      );
    });
  }

  private scope(context: OrcaRlsContext, requestedTenantId?: string) {
    if (
      context.action.startsWith('stock_notification.') === false ||
      context.actorScope === 'SYSTEM'
    )
      throw inventoryError(
        'FORBIDDEN',
        'An authenticated notification settings scope is required.',
      );
    if (context.actorScope === 'TENANT') {
      if (requestedTenantId && requestedTenantId !== context.tenantId)
        throw inventoryError(
          'FORBIDDEN',
          'Seller settings are scoped to the current tenant.',
        );
      return {
        tenantId: context.tenantId,
        warehouseId: null,
        scopeKey: 'seller',
      };
    }
    if (!context.warehouseId || !requestedTenantId)
      throw inventoryError(
        'WAREHOUSE_REQUIRED',
        'Select a seller and assigned warehouse.',
      );
    return {
      tenantId: requestedTenantId,
      warehouseId: context.warehouseId,
      scopeKey: context.warehouseId,
    };
  }

  private validateInput(
    input: InventoryNotificationSettingDto,
    context: OrcaRlsContext,
  ) {
    if (
      context.actorScope === 'PLATFORM' &&
      (input.emailRecipient !== undefined ||
        input.zaloRecipient !== undefined ||
        input.channels !== undefined)
    )
      throw inventoryError(
        'FORBIDDEN',
        'Only the seller owner can configure message recipients and channels.',
      );
    if (
      (context.actorScope === 'TENANT' &&
        (input.channels ?? []).includes('EMAIL') &&
        !input.emailRecipient) ||
      (context.actorScope === 'TENANT' &&
        (input.channels ?? []).includes('ZALO') &&
        !input.zaloRecipient)
    )
      throw inventoryError(
        'INVALID_NOTIFICATION_SETTING',
        'Each enabled channel needs a recipient.',
      );
  }

  private async assertWarehouseTenant(
    context: OrcaRlsContext,
    tenantId: string,
    warehouseId: string,
  ) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.warehouseId !== warehouseId
    )
      throw inventoryError(
        'FORBIDDEN',
        'The selected warehouse is outside this scope.',
      );
    const canSeeStock = await this.db.withOrcaContext(
      { ...context, action: 'inventory.read' },
      (tx) =>
        tx.inventoryStock.findFirst({
          where: { tenantId, warehouseId, positionKind: 'LOT_BIN' },
          select: { id: true },
        }),
    );
    if (!canSeeStock)
      throw inventoryError(
        'NOT_FOUND',
        'No seller stock is available in this assigned warehouse.',
      );
  }

  private view(
    row: InventoryNotificationSetting | null,
    tenantId: string,
    warehouseId: string | null,
    includeRecipient: boolean,
  ): InventoryNotificationSettingView {
    return {
      tenantId: includeRecipient ? tenantId : null,
      warehouseId,
      version: row?.version ?? 0,
      expiryEnabled: row?.expiryEnabled ?? DEFAULTS.expiryEnabled,
      lowStockEnabled: row?.lowStockEnabled ?? DEFAULTS.lowStockEnabled,
      lowStockAvailable: true,
      warningDays: row?.warningDays ?? DEFAULTS.warningDays,
      transitDays: row?.transitDays ?? DEFAULTS.transitDays,
      bufferDays: row?.bufferDays ?? DEFAULTS.bufferDays,
      emailRecipient: includeRecipient ? (row?.emailRecipient ?? null) : null,
      zaloRecipient: includeRecipient ? (row?.zaloRecipient ?? null) : null,
      channels: includeRecipient ? (row?.channels ?? []) : [],
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }
}
