import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialCrypto } from '@orca/catalog';
import { PrismaService } from '@orca/db';

import type { OrderSellerPrincipal } from '../domain/order-intake.types';
import { orderIntakeError } from '../domain/order-intake.errors';
import {
  ManagedSheetProvisioner,
  type ManagedSheetResult,
} from '../ports/managed-sheet-provisioner';
import { OrderImportService } from './order-import.service';

const PROVIDER = 'ORCA_MANAGED_ORDER_SHEETS';
interface SavedSetup {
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
      if (record?.status === 'CONNECTED') return { record, ready: true };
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
        await tx.integrationConnection.updateMany({
          where: { tenantId: context.tenantId, id: record.id },
          data: { status: 'UNVERIFIED', lastError: null },
        });
        return { record, ready: false };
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
          encryptedCredentials: { ...this.crypto.encrypt({}) },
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
        ownerEmail,
        templateBase64: template.contentBase64,
        channelKey: metadata.channelKey,
      });
      await this.save(
        context,
        lease.record.id,
        { ...metadata, ...result },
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
