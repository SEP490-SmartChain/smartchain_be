import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';

import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import type {
  CarrierWebhookSettingsResponseDto,
  UpdateCarrierWebhookSettingsDto,
} from '../dto/carrier-webhook-settings.dto';
import type { TrackingCarrierCode } from '../domain/carrier-events';

const CARRIERS: readonly TrackingCarrierCode[] = [
  'GHN',
  'GHTK',
  'VIETTEL_POST',
];
interface StoredSettings {
  version: number;
  enabled: boolean;
  tokenHash: string | null;
  publicBaseUrl: string | null;
}
export function webhookTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
function settingsError(
  category:
    | 'VALIDATION'
    | 'CONFLICT'
    | 'AUTHORIZATION'
    | 'DEPENDENCY_UNAVAILABLE',
  reason: string,
): ApplicationError {
  return new ApplicationError({
    category,
    code: `TRACKING.WEBHOOK_${reason}`,
    message: `Carrier webhook configuration failed (${reason}).`,
  });
}

@Injectable()
export class CarrierWebhookSettingsService {
  private readonly audit = new Logger('AuditLog');
  constructor(
    private readonly db: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private environment(): 'SANDBOX' | 'PRODUCTION' {
    const value =
      this.config.get<string>('CARRIER_ENVIRONMENT')?.trim() || 'SANDBOX';
    if (value !== 'SANDBOX' && value !== 'PRODUCTION')
      throw settingsError('DEPENDENCY_UNAVAILABLE', 'ENVIRONMENT_INVALID');
    return value;
  }

  private key(carrier: TrackingCarrierCode): string {
    return `CARRIER_WEBHOOK:${this.environment()}:${carrier}`;
  }

  private carrier(code: string): TrackingCarrierCode {
    const carrier = CARRIERS.find((value) => value === code);
    if (!carrier) throw settingsError('VALIDATION', 'CARRIER_UNSUPPORTED');
    return carrier;
  }

  private origin(value: string): string {
    try {
      const url = new URL(value);
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (
        (url.protocol !== 'https:' &&
          !(
            url.protocol === 'http:' &&
            local &&
            this.environment() === 'SANDBOX'
          )) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname !== '/' ||
        (local && this.environment() === 'PRODUCTION')
      )
        throw new Error('Invalid origin');
      return url.origin;
    } catch {
      throw settingsError('VALIDATION', 'PUBLIC_URL_INVALID');
    }
  }

  private decode(value: string, resolveOrigin = true): StoredSettings {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw settingsError('DEPENDENCY_UNAVAILABLE', 'SETTINGS_INVALID');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw settingsError('DEPENDENCY_UNAVAILABLE', 'SETTINGS_INVALID');
    const row = parsed as Record<string, unknown>;
    if (
      !Number.isInteger(row['version']) ||
      typeof row['version'] !== 'number' ||
      row['version'] < 1 ||
      typeof row['enabled'] !== 'boolean' ||
      !(
        row['tokenHash'] === null ||
        (typeof row['tokenHash'] === 'string' &&
          /^[a-f0-9]{64}$/.test(row['tokenHash']))
      ) ||
      !(
        row['publicBaseUrl'] === null ||
        typeof row['publicBaseUrl'] === 'string'
      )
    )
      throw settingsError('DEPENDENCY_UNAVAILABLE', 'SETTINGS_INVALID');
    return {
      version: row['version'],
      enabled: row['enabled'],
      tokenHash: row['tokenHash'],
      publicBaseUrl:
        row['publicBaseUrl'] === null || !resolveOrigin
          ? null
          : this.origin(row['publicBaseUrl']),
    };
  }

  private fallback(
    carrier: TrackingCarrierCode,
    resolveOrigin = true,
  ): StoredSettings {
    const token = this.config.get<string>(`CARRIER_WEBHOOK_TOKEN_${carrier}`);
    const base = this.config.get<string>('CARRIER_WEBHOOK_PUBLIC_BASE_URL');
    return {
      version: 0,
      enabled: Boolean(token?.trim()),
      tokenHash: token?.trim() ? webhookTokenHash(token) : null,
      publicBaseUrl: base && resolveOrigin ? this.origin(base) : null,
    };
  }

  private view(
    carrier: TrackingCarrierCode,
    stored: StoredSettings,
    fromDatabase: boolean,
  ): CarrierWebhookSettingsResponseDto {
    const callbackPath = `/api/v1/webhooks/carriers/${carrier}`;
    return {
      carrierCode: carrier,
      environment: this.environment(),
      publicBaseUrl: stored.publicBaseUrl,
      callbackPath,
      callbackUrl: stored.publicBaseUrl
        ? `${stored.publicBaseUrl}${callbackPath}`
        : null,
      enabled: stored.enabled,
      hasToken: stored.tokenHash !== null,
      source: fromDatabase
        ? 'DATABASE'
        : stored.tokenHash
          ? 'ENVIRONMENT'
          : 'NONE',
      version: stored.version,
    };
  }

  private async authorized<T>(
    context: OrcaPlatformRlsContext,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (context.actorScope !== 'PLATFORM' || context.tenantId !== undefined)
      throw settingsError('AUTHORIZATION', 'FORBIDDEN');
    return this.db.withOrcaContext(
      { ...context, action: 'carrier.update' },
      async (tx) => {
        // SystemSetting is global configuration. Recheck the live Admin grant in the same transaction.
        const rows = await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_resource_allowed('carrier', NULL, NULL, 'update') AS allowed`;
        if (rows[0]?.allowed !== true)
          throw settingsError('AUTHORIZATION', 'FORBIDDEN');
        return operation(tx);
      },
    );
  }

  list(
    context: OrcaPlatformRlsContext,
  ): Promise<CarrierWebhookSettingsResponseDto[]> {
    return this.authorized(context, async (tx) => {
      const rows = await tx.systemSetting.findMany({
        where: { key: { in: CARRIERS.map((carrier) => this.key(carrier)) } },
      });
      return CARRIERS.map((carrier) => {
        const row = rows.find((item) => item.key === this.key(carrier));
        return this.view(
          carrier,
          row ? this.decode(row.value) : this.fallback(carrier),
          Boolean(row),
        );
      });
    });
  }

  async update(
    context: OrcaPlatformRlsContext,
    code: string,
    input: UpdateCarrierWebhookSettingsDto,
  ): Promise<CarrierWebhookSettingsResponseDto> {
    const carrier = this.carrier(code);
    const publicBaseUrl = this.origin(input.publicBaseUrl);
    const result = await this.authorized(context, async (tx) => {
      const key = this.key(carrier);
      const row = await tx.systemSetting.findUnique({ where: { key } });
      const current = row ? this.decode(row.value) : this.fallback(carrier);
      if (current.version !== input.expectedVersion)
        throw settingsError('CONFLICT', 'SETTINGS_STALE');
      const next: StoredSettings = {
        version: current.version + 1,
        enabled: input.enabled,
        publicBaseUrl,
        tokenHash: input.token
          ? webhookTokenHash(input.token)
          : current.tokenHash,
      };
      if (next.enabled && !next.tokenHash)
        throw settingsError('VALIDATION', 'TOKEN_REQUIRED');
      const value = JSON.stringify(next);
      const write = row
        ? await tx.systemSetting.updateMany({
            where: { key, value: row.value },
            data: { value },
          })
        : await tx.systemSetting.createMany({
            data: [{ key, value }],
            skipDuplicates: true,
          });
      if (write.count !== 1) throw settingsError('CONFLICT', 'SETTINGS_STALE');
      return this.view(carrier, next, true);
    });
    this.audit.log({
      audit: true,
      actor_scope: 'PLATFORM',
      user_id: context.platformUserId,
      action: 'carrier_webhook.configured',
      carrier_code: carrier,
      environment: result.environment,
      enabled: result.enabled,
      version: result.version,
    });
    return result;
  }

  async authentication(
    carrier: TrackingCarrierCode,
  ): Promise<{ enabled: boolean; tokenHash: string | null }> {
    // Public callback reads only this deployment/provider's reserved setting; callers cannot choose keys.
    // The display origin is irrelevant here, so a misconfigured URL cannot reject valid callbacks.
    const row = await this.db.systemSetting.findUnique({
      where: { key: this.key(carrier) },
      select: { value: true },
    });
    const settings = row
      ? this.decode(row.value, false)
      : this.fallback(carrier, false);
    return { enabled: settings.enabled, tokenHash: settings.tokenHash };
  }
}
