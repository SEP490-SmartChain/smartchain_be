import { ConfigService } from '@nestjs/config';

import { commercialError } from './commercial.errors';

export const ASN_WAREHOUSE_SELECTION_VERSION = 1 as const;

export const OPEN_ASN_STATUSES = [
  'SUBMITTED',
  'ARRIVED',
  'RECEIVING',
  'DISCREPANCY',
  'READY_FOR_PUTAWAY',
] as const;

export interface StoredAsnWarehouseSelection {
  readonly version: 1;
  readonly warehouseIds: readonly string[];
}

export interface SelectedWarehouseView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly isActive: boolean;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function warehouseSelectionEnabled(config?: ConfigService): boolean {
  return (
    config?.get<string>('COMMERCIAL_WAREHOUSE_SELECTION_ENABLED') === 'true'
  );
}

export function normalizeIncomingSelectionForReplay(
  raw: readonly string[] | undefined,
): StoredAsnWarehouseSelection | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw commercialError(
      'INVALID_WAREHOUSE_SELECTION',
      'Select at least one active ORCA warehouse.',
      'VALIDATION',
    );
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw commercialError(
        'INVALID_WAREHOUSE_SELECTION',
        'Each selected warehouse must be a valid UUID.',
        'VALIDATION',
      );
    }
    const id = item.trim().toLowerCase();
    if (!UUID_PATTERN.test(id)) {
      throw commercialError(
        'INVALID_WAREHOUSE_SELECTION',
        'Each selected warehouse must be a valid UUID.',
        'VALIDATION',
      );
    }
    if (seen.has(id)) {
      throw commercialError(
        'INVALID_WAREHOUSE_SELECTION',
        'Duplicate warehouses are not allowed.',
        'VALIDATION',
      );
    }
    seen.add(id);
    normalized.push(id);
  }
  normalized.sort();
  return {
    version: ASN_WAREHOUSE_SELECTION_VERSION,
    warehouseIds: normalized,
  };
}

export function allowedWarehouseRange(
  planCode: string,
  warehouseAllowance: number,
): { readonly min: number; readonly max: number } | null {
  if (
    planCode === 'ENTERPRISE' ||
    !Number.isInteger(warehouseAllowance) ||
    warehouseAllowance < 1
  ) {
    return null;
  }
  if (planCode === 'BASIC') {
    return { min: 1, max: 1 };
  }
  if (planCode === 'STANDARD') {
    const max = Math.min(3, warehouseAllowance);
    return max >= 1 ? { min: 1, max } : null;
  }
  const max = Math.min(3, warehouseAllowance);
  return max >= 1 ? { min: 1, max } : null;
}

export function normalizeSelectionForPlan(
  raw: readonly string[] | undefined,
  planCode: string,
  warehouseAllowance: number,
  required: boolean,
): StoredAsnWarehouseSelection | null {
  if (raw === undefined) {
    if (required) {
      throw commercialError(
        'INVALID_WAREHOUSE_SELECTION',
        'Warehouse selection is required for this plan. Reload the page and choose active warehouses.',
        'VALIDATION',
      );
    }
    return null;
  }
  const range = allowedWarehouseRange(planCode, warehouseAllowance);
  if (!range) {
    throw commercialError(
      'INVALID_WAREHOUSE_SELECTION',
      'Warehouse selection is only supported for published Basic and Standard plans.',
      'VALIDATION',
    );
  }
  const selection = normalizeIncomingSelectionForReplay(raw);
  if (!selection) {
    throw commercialError(
      'INVALID_WAREHOUSE_SELECTION',
      'Select active ORCA warehouses for this plan.',
      'VALIDATION',
    );
  }
  if (
    selection.warehouseIds.length < range.min ||
    selection.warehouseIds.length > range.max
  ) {
    throw commercialError(
      'INVALID_WAREHOUSE_SELECTION',
      planCode === 'BASIC'
        ? 'The Basic plan requires selecting exactly 1 active ORCA warehouse.'
        : `The Standard plan requires selecting between 1 and ${range.max} active ORCA warehouses.`,
      'VALIDATION',
    );
  }
  return selection;
}

export function readStoredAsnWarehouseSelection(
  value: unknown,
): StoredAsnWarehouseSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record['version'] !== ASN_WAREHOUSE_SELECTION_VERSION ||
    !Array.isArray(record['warehouseIds']) ||
    record['warehouseIds'].length === 0 ||
    record['warehouseIds'].length > 3
  ) {
    return null;
  }
  const normalized: string[] = [];
  for (const item of record['warehouseIds']) {
    if (typeof item !== 'string') return null;
    const id = item.trim().toLowerCase();
    if (!UUID_PATTERN.test(id)) return null;
    const previous = normalized[normalized.length - 1];
    if (previous !== undefined && id <= previous) {
      return null;
    }
    normalized.push(id);
  }
  return {
    version: ASN_WAREHOUSE_SELECTION_VERSION,
    warehouseIds: normalized,
  };
}

export function isValidSelectionForPlan(
  selection: StoredAsnWarehouseSelection | null,
  planCode: string,
  warehouseAllowance: number,
): boolean {
  if (!selection) return false;
  const range = allowedWarehouseRange(planCode, warehouseAllowance);
  if (!range) return false;
  return (
    selection.warehouseIds.length >= range.min &&
    selection.warehouseIds.length <= range.max
  );
}

export function sameWarehouseSelection(
  a: StoredAsnWarehouseSelection | null,
  b: StoredAsnWarehouseSelection | null,
): boolean {
  if (a === null || b === null) return a === b;
  if (
    a.version !== b.version ||
    a.warehouseIds.length !== b.warehouseIds.length
  ) {
    return false;
  }
  return a.warehouseIds.every((id, index) => id === b.warehouseIds[index]);
}
