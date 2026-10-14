import { Injectable } from '@nestjs/common';
import { ApplicationError } from '@smartchain/shared';

import { CatalogClock } from '../adapters/catalog-clock';
import { OrderAddressApiClient } from '../adapters/order-address-api.client';
import type { OrderLocation } from './order-locations.service';

const FRESH_MS = 24 * 60 * 60 * 1000;
const STALE_MS = 7 * FRESH_MS;
const RETRY_MS = 30000;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function code(value: unknown, width: number): string {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value >= 10 ** width
  )
    throw new Error('Invalid administrative code.');
  return String(value).padStart(width, '0');
}

function name(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 200)
    throw new Error('Invalid administrative name.');
  return value.trim();
}

/** Validate the entire response before replacing the last successful snapshot. */
function locations(value: unknown): OrderLocation[] {
  if (!Array.isArray(value) || !value.length || value.length > 100)
    throw new Error('Invalid province list.');
  const rows: OrderLocation[] = [];
  const codes = new Set<string>();
  const append = (row: OrderLocation) => {
    if (codes.has(row.code) || rows.length >= 20000)
      throw new Error('Duplicate or excessive administrative records.');
    codes.add(row.code);
    rows.push(row);
  };
  for (const province of value) {
    if (
      !record(province) ||
      !Array.isArray(province.wards) ||
      !province.wards.length
    )
      throw new Error('Missing province wards.');
    const parentCode = code(province.code, 2);
    append({
      code: parentCode,
      name: name(province.name),
      type: 'PROVINCE',
      parentCode: null,
    });
    for (const ward of province.wards) {
      if (
        !record(ward) ||
        (ward.province_code !== undefined &&
          code(ward.province_code, 2) !== parentCode)
      )
        throw new Error('Invalid ward hierarchy.');
      append({
        code: code(ward.code, 5),
        name: name(ward.name),
        type: 'WARD',
        parentCode,
      });
    }
  }
  return rows.sort(
    (a, b) =>
      a.name.localeCompare(b.name, 'vi') || a.code.localeCompare(b.code),
  );
}

/** Public reference data shared by form, Excel, channel and normalization worker. */
@Injectable()
export class OrderAddressDirectory {
  private snapshot: OrderLocation[] | undefined;
  private loadedAt = 0;
  private retryAt = 0;
  private pending: Promise<OrderLocation[]> | undefined;

  constructor(
    private readonly api: OrderAddressApiClient,
    private readonly clock: CatalogClock,
  ) {}

  async get(): Promise<OrderLocation[]> {
    const now = this.clock.now().getTime();
    if (this.snapshot && now - this.loadedAt < FRESH_MS)
      return this.snapshot.map((row) => ({ ...row }));
    if (now < this.retryAt) return this.fallback(now);
    if (!this.pending) {
      this.pending = this.refresh().finally(() => {
        this.pending = undefined;
      });
    }
    return (await this.pending).map((row) => ({ ...row }));
  }

  private async refresh(): Promise<OrderLocation[]> {
    try {
      const rows = locations(await this.api.load());
      this.snapshot = rows;
      this.loadedAt = this.clock.now().getTime();
      this.retryAt = 0;
      return rows;
    } catch {
      const now = this.clock.now().getTime();
      this.retryAt = now + RETRY_MS;
      return this.fallback(now);
    }
  }

  private fallback(now: number): OrderLocation[] {
    if (this.snapshot && now - this.loadedAt < STALE_MS)
      return this.snapshot.map((row) => ({ ...row }));
    throw new ApplicationError({
      code: 'CATALOG.ADDRESS_DIRECTORY_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
      message:
        'The address directory is temporarily unavailable. Please retry.',
      messageKey: 'common.dependencyUnavailable',
      retryable: true,
    });
  }
}
