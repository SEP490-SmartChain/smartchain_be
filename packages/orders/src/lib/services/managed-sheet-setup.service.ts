import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialCrypto } from '@orca/catalog';
import { PrismaService } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import type { OrderSellerPrincipal } from '../domain/order-intake.types';
import { orderIntakeError } from '../domain/order-intake.errors';
import {
  ManagedSheetProvisioner,
  type ManagedSheetResult,
} from '../ports/managed-sheet-provisioner';
import { OrderImportService } from './order-import.service';

const PROVIDER = 'ORCA_MANAGED_ORDER_SHEETS';
export const MANAGED_SHEET_VERSION = '4';
interface SavedSetup {
  templateVersion?: string;
  documentKey?: string;
  previousSpreadsheetId?: string;
  previousSheetId?: string;
  channelKey?: string;
  channelKeyId?: string;
  spreadsheetId?: string;
  sheetId?: string;
  name?: string;
}
function savedSetup(value: Record<string, unknown>): SavedSetup {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([key, field]) =>
        [
          'templateVersion',
          'documentKey',
          'previousSpreadsheetId',
          'previousSheetId',
          'channelKey',
          'channelKeyId',
          'spreadsheetId',
          'sheetId',
          'name',
        ].includes(key) && typeof field === 'string',
    ),
  );
}

@Injectable()
export class ManagedSheetSetupService {
  constructor(
    private readonly db: PrismaService,
    private readonly crypto: CredentialCrypto,
    private readonly importer: OrderImportService,
    private readonly provisioner: ManagedSheetProvisioner,
    private readonly config: ConfigService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  available(): boolean {
    return (
      this.config.get<string>('ORCA_MANAGED_SHEETS_ENABLED') === 'true' &&
      this.provisioner.available()
    );
  }

  async current(context: OrderSellerPrincipal) {
    if (this.config.get<string>('ORCA_MANAGED_SHEETS_ENABLED') !== 'true')
      return null;
    return this.db.withOrcaActor(context, async (tx) => {
      const record = await tx.integrationConnection.findFirst({
        where: {
          tenantId: context.tenantId,
          provider: PROVIDER,
          deletedAt: null,
        },
        orderBy: { createdAt: 'asc' },
      });
      if (!record) return null;
      const metadata = savedSetup(
        this.crypto.decrypt(record.encryptedCredentials),
      );
      return {
        id: record.id,
        status:
          record.status === 'UNVERIFIED' &&
          Date.now() - record.updatedAt.getTime() >= 600000
            ? 'FAILED'
            : record.status === 'FAILED' &&
                Date.now() - record.updatedAt.getTime() < 180000
              ? 'UNVERIFIED'
              : record.status,
        updatedAt: record.updatedAt,
        metadata,
      };
    });
  }

  async create(
    context: OrderSellerPrincipal,
    ownerEmail: string,
    issueChannelKey: () => Promise<{ rawKey: string; apiKey: { id: string } }>,
  ): Promise<ManagedSheetResult> {
    if (!this.available())
      throw orderIntakeError(
        'ORDERS.SHEET_SETUP_UNAVAILABLE',
        'DEPENDENCY_UNAVAILABLE',
        'ORCA has not enabled automatic Google Sheets setup. Please contact ORCA support.',
      );
    const lease = await this.db.withOrcaActor(context, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`managed-sheet.${context.tenantId}`}, 0))`;
      const record = await tx.integrationConnection.findFirst({
        where: {
          tenantId: context.tenantId,
          provider: PROVIDER,
          deletedAt: null,
        },
      });
      const metadata = record
        ? savedSetup(this.crypto.decrypt(record.encryptedCredentials))
        : {};
      if (
        record?.status === 'CONNECTED' &&
        metadata.templateVersion === MANAGED_SHEET_VERSION
      )
        return { record, ready: true };
      if (
        record?.status === 'UNVERIFIED' &&
        Date.now() - record.updatedAt.getTime() < 600000
      )
        throw orderIntakeError(
          'ORDERS.SHEET_SETUP_IN_PROGRESS',
          'CONFLICT',
          'Your sheet is being prepared. Refresh its status shortly.',
        );
      if (
        record?.status === 'FAILED' &&
        Date.now() - record.updatedAt.getTime() < 180000
      )
        throw orderIntakeError(
          'ORDERS.SHEET_SETUP_IN_PROGRESS',
          'CONFLICT',
          'ORCA is checking the previous setup. Refresh the status in a few minutes.',
        );
      if (record) {
        // Persist a fresh identity before external calls; never reinterpret legacy rows.
        if (!metadata.documentKey) {
          metadata.documentKey = randomUUID();
          metadata.previousSpreadsheetId = metadata.spreadsheetId;
          metadata.previousSheetId = metadata.sheetId;
        }
        const encryptedCredentials = {
          ...this.crypto.encrypt(
            Object.fromEntries(
              Object.entries(metadata).filter(
                ([, value]) => typeof value === 'string',
              ),
            ),
          ),
        };
        await tx.integrationConnection.updateMany({
          where: { tenantId: context.tenantId, id: record.id },
          data: { status: 'UNVERIFIED', lastError: null, encryptedCredentials },
        });
        return { record: { ...record, encryptedCredentials }, ready: false };
      }
      const id = randomUUID();
      const created = await tx.integrationConnection.create({
        data: {
          id,
          tenantId: context.tenantId,
          provider: PROVIDER,
          name: 'ORCA order sheet',
          environment:
            this.config.get<string>('NODE_ENV') === 'production'
              ? 'PRODUCTION'
              : 'SANDBOX',
          authType: 'API_KEY',
          encryptedCredentials: { ...this.crypto.encrypt({ documentKey: id }) },
        },
      });
      return { record: created, ready: false };
    });
    const metadata = savedSetup(
      this.crypto.decrypt(lease.record.encryptedCredentials),
    );
    if (
      lease.ready &&
      metadata.spreadsheetId &&
      metadata.sheetId &&
      metadata.name
    )
      return {
        spreadsheetId: metadata.spreadsheetId,
        sheetId: metadata.sheetId,
        name: metadata.name,
      };
    if (lease.ready)
      throw orderIntakeError(
        'ORDERS.SHEET_SETUP_NOT_CONFIRMED',
        'DEPENDENCY_UNAVAILABLE',
        'The existing connection requires ORCA support.',
      );
    try {
      if (!metadata.channelKey) {
        const key = await issueChannelKey();
        metadata.channelKey = key.rawKey;
        metadata.channelKeyId = key.apiKey.id;
        await this.save(context, lease.record.id, metadata, 'UNVERIFIED');
      }
      const template = await this.importer.template(context, true);
      const result = await this.provisioner.provision({
        connectionId: lease.record.id,
        documentKey: metadata.documentKey,
        ownerEmail,
        templateBase64: template.contentBase64,
        channelKey: metadata.channelKey,
      });
      await this.save(
        context,
        lease.record.id,
        { ...metadata, ...result, templateVersion: MANAGED_SHEET_VERSION },
        'CONNECTED',
      );
      return result;
    } catch {
      await this.db.withOrcaActor(context, (tx) =>
        tx.integrationConnection.updateMany({
          where: { tenantId: context.tenantId, id: lease.record.id },
          data: { status: 'FAILED', lastError: 'SETUP_NOT_CONFIRMED' },
        }),
      );
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `sheet-sync-failed:${lease.record.id}:${Date.now()}`,
          topic: 'orders.sheet_sync_failed',
          tenantId: context.tenantId,
          payload: {
            connectionId: lease.record.id,
            reasonCode: 'SETUP_NOT_CONFIRMED',
          },
        })
        .catch(() => undefined);
      throw orderIntakeError(
        'ORDERS.SHEET_SETUP_NOT_CONFIRMED',
        'DEPENDENCY_UNAVAILABLE',
        'Sheet setup was not confirmed. Retry the same setup; do not create another sheet manually.',
      );
    }
  }
  private async save(
    context: OrderSellerPrincipal,
    id: string,
    metadata: SavedSetup,
    status: 'UNVERIFIED' | 'CONNECTED',
  ): Promise<void> {
    const values = Object.fromEntries(
      Object.entries(metadata).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    await this.db.withOrcaActor(context, (tx) =>
      tx.integrationConnection.updateMany({
        where: { tenantId: context.tenantId, id },
        data: {
          encryptedCredentials: { ...this.crypto.encrypt(values) },
          status,
          lastError: null,
        },
      }),
    );
  }
}
