import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@orca/db';

import type { OrderSellerPrincipal } from '../domain/order-intake.types';
import {
  MANAGED_SHEET_VERSION,
  ManagedSheetSetupService,
} from './managed-sheet-setup.service';

interface SheetBinding {
  tenantId: string;
  spreadsheetId: string;
  sheetId: string;
  name: string;
}
export interface SellerSheetConnection {
  status: 'NOT_CONFIGURED' | 'CONFIGURED';
  spreadsheetUrl: string | null;
  name: string | null;
  pollIntervalSeconds: number | null;
  lastOrderReceivedAt: string | null;
  upgradeAvailable?: boolean;
  previousSpreadsheetUrl?: string;
  setupAvailable?: boolean;
  setupState?: 'NONE' | 'PREPARING' | 'FAILED';
}

/** Operator-provisioned bindings mirror the deployed n8n workflow, never a seller-supplied URL. */
export function parseSheetBindings(raw: string): readonly SheetBinding[] {
  const values: unknown = JSON.parse(raw);
  if (!Array.isArray(values) || values.length > 1000)
    throw new Error('Invalid Sheets bindings');
  const tenants = new Set<string>();
  const sheets = new Set<string>();
  return values.map((value: unknown) => {
    if (
      !value ||
      typeof value !== 'object' ||
      !('tenantId' in value) ||
      !('spreadsheetId' in value) ||
      !('sheetId' in value) ||
      !('name' in value) ||
      typeof value.tenantId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        value.tenantId,
      ) ||
      typeof value.spreadsheetId !== 'string' ||
      !/^[A-Za-z0-9_-]{20,150}$/.test(value.spreadsheetId) ||
      typeof value.sheetId !== 'string' ||
      !/^\d{1,12}$/.test(value.sheetId) ||
      typeof value.name !== 'string' ||
      !value.name.trim() ||
      value.name.length > 150 ||
      tenants.has(value.tenantId.toLowerCase()) ||
      sheets.has(value.spreadsheetId)
    ) {
      throw new Error('Invalid Sheets binding');
    }
    tenants.add(value.tenantId.toLowerCase());
    // Google grants access at document level, not just at a tab: never share a document across sellers.
    sheets.add(value.spreadsheetId);
    return {
      tenantId: value.tenantId.toLowerCase(),
      spreadsheetId: value.spreadsheetId,
      sheetId: value.sheetId,
      name: value.name.trim(),
    };
  });
}

@Injectable()
export class SellerSheetConnectionService {
  constructor(
    private readonly config: ConfigService,
    private readonly db: PrismaService,
    @Optional() private readonly managed?: ManagedSheetSetupService,
  ) {}

  async get(context: OrderSellerPrincipal): Promise<SellerSheetConnection> {
    let binding = parseSheetBindings(
      this.config.get<string>('ORDER_GOOGLE_SHEETS_BINDINGS') || '[]',
    ).find((entry) => entry.tenantId === context.tenantId);
    const setup = binding ? null : await this.managed?.current(context);
    if (setup?.status === 'CONNECTED') {
      const data = setup.metadata;
      if (
        data.spreadsheetId &&
        /^[A-Za-z0-9_-]{20,150}$/.test(data.spreadsheetId) &&
        data.sheetId &&
        /^\d{1,12}$/.test(data.sheetId) &&
        data.name
      )
        binding = {
          tenantId: context.tenantId,
          spreadsheetId: data.spreadsheetId,
          sheetId: data.sheetId,
          name: data.name,
        };
    }
    if (!binding)
      return {
        status: 'NOT_CONFIGURED',
        spreadsheetUrl: null,
        name: null,
        pollIntervalSeconds: null,
        lastOrderReceivedAt: null,
        ...(this.managed
          ? {
              setupAvailable: this.managed.available(),
              setupState:
                setup?.status === 'UNVERIFIED'
                  ? ('PREPARING' as const)
                  : setup?.status === 'FAILED'
                    ? ('FAILED' as const)
                    : ('NONE' as const),
            }
          : {}),
      };
    const last = await this.db.withOrcaActor(
      { ...context, action: 'orders.read' },
      (tx) =>
        tx.order.findFirst({
          where: { tenantId: context.tenantId, sourceChannel: 'Google Sheets' },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
    );
    return {
      status: 'CONFIGURED',
      ...(setup
        ? {
            upgradeAvailable:
              setup.metadata.templateVersion !== MANAGED_SHEET_VERSION &&
              (this.managed?.available() ?? false),
            ...(setup.metadata.previousSpreadsheetId &&
            /^[A-Za-z0-9_-]{20,150}$/.test(
              setup.metadata.previousSpreadsheetId,
            ) &&
            setup.metadata.previousSheetId &&
            /^\d{1,12}$/.test(setup.metadata.previousSheetId)
              ? {
                  previousSpreadsheetUrl: `https://docs.google.com/spreadsheets/d/${setup.metadata.previousSpreadsheetId}/edit#gid=${setup.metadata.previousSheetId}`,
                }
              : {}),
          }
        : {}),
      name: binding.name,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${binding.spreadsheetId}/edit#gid=${binding.sheetId}`,
      pollIntervalSeconds: 60,
      lastOrderReceivedAt: last?.createdAt.toISOString() ?? null,
    };
  }
}
