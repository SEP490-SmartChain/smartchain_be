import { createHash } from 'node:crypto';

import type { StandardShipmentStatus } from './shipment-status';

export type TrackingCarrierCode = 'GHN' | 'GHTK' | 'VIETTEL_POST';

export interface NormalizedCarrierEvent {
  readonly carrierCode: TrackingCarrierCode;
  readonly trackingNumber: string;
  readonly clientReference: string | null;
  readonly rawCode: string;
  readonly eventTime: Date;
  readonly reason: string | null;
  readonly mapping:
    | { readonly kind: 'STATUS'; readonly status: StandardShipmentStatus }
    /** Sự kiện hợp lệ nhưng không phải trạng thái chính thức (ví dụ GHTK shipper-report 123/127...). */
    | { readonly kind: 'INFORMATIONAL' }
    /** Mã lạ: giữ bằng chứng + exception UNMAPPED_STATUS, không đoán (SRS 6.9). */
    | { readonly kind: 'UNMAPPED' };
}

export class CarrierEventInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CarrierEventInvalidError';
  }
}

type Mapping = NormalizedCarrierEvent['mapping'];
const status = (value: StandardShipmentStatus): Mapping => ({
  kind: 'STATUS',
  status: value,
});
const INFO: Mapping = { kind: 'INFORMATIONAL' };

/** Bảng mã theo https://developer.ghn.vn/en/docs/master-data/order-status (kiểm tra 17/10/2026). */
const GHN_STATUS: Readonly<Record<string, Mapping>> = {
  ready_to_pick: status('LABEL_CREATED'),
  picking: status('LABEL_CREATED'),
  money_collect_picking: status('LABEL_CREATED'),
  picked: status('PICKED_UP'),
  storing: status('IN_TRANSIT'),
  sorting: status('IN_TRANSIT'),
  transporting: status('IN_TRANSIT'),
  delivering: status('IN_TRANSIT'),
  money_collect_delivering: status('IN_TRANSIT'),
  delivered: status('DELIVERED'),
  delivery_fail: status('DELIVERY_FAILED'),
  waiting_to_return: status('RETURNING'),
  return: status('RETURNING'),
  return_transporting: status('RETURNING'),
  return_sorting: status('RETURNING'),
  returning: status('RETURNING'),
  return_fail: status('RETURNING'),
  returned: status('RETURNED'),
  cancel: status('CANCELLED'),
  // exception, lost, damage, scrap: cố ý KHÔNG ánh xạ → UNMAPPED_STATUS để người vận hành xử lý.
};

/** Bảng mã theo https://api.ghtk.vn/docs/submit-order/webhook/ (kiểm tra 17/10/2026). */
const GHTK_STATUS: Readonly<Record<number, Mapping>> = {
  [-1]: status('CANCELLED'),
  1: status('LABEL_CREATED'),
  2: status('LABEL_CREATED'),
  12: status('LABEL_CREATED'),
  7: status('LABEL_CREATED'),
  8: status('LABEL_CREATED'),
  3: status('PICKED_UP'),
  4: status('IN_TRANSIT'),
  10: status('IN_TRANSIT'),
  5: status('DELIVERED'),
  6: status('DELIVERED'),
  9: status('DELIVERY_FAILED'),
  20: status('RETURNING'),
  21: status('RETURNED'),
  11: status('RETURNED'),
  // 123/127/128/45/49/410 là báo cáo của shipper, GHTK nói không phải trạng thái chính thức.
  123: INFO,
  127: INFO,
  128: INFO,
  45: INFO,
  49: INFO,
  410: INFO,
  // 13 (đơn đền bù): không ánh xạ → UNMAPPED.
};

function obj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new CarrierEventInvalidError('Payload must be a JSON object.');
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, max = 100): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max)
    throw new CarrierEventInvalidError(`Invalid ${field}.`);
  return value.trim();
}

function optionalText(value: unknown, max = 500): string | null {
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim().slice(0, max)
    : null;
}

/**
 * GHTK/GHN trả ISO 8601. Chuỗi không có múi giờ được hiểu là giờ Việt Nam (+07:00) — giả định có
 * chủ đích vì tài liệu hãng không nêu rõ; chuỗi có `Z`/offset giữ nguyên.
 */
export function parseCarrierTime(value: unknown, field: string): Date {
  const raw = text(value, field, 40);
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const normalized = hasZone ? raw : `${raw.replace(' ', 'T')}+07:00`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime()))
    throw new CarrierEventInvalidError(`Invalid ${field}.`);
  return date;
}

export function normalizeGhnEvent(
  payload: unknown,
): NormalizedCarrierEvent | null {
  const body = obj(payload);
  // GHN còn gửi update_weight/update_cod/update_fee/cod...: không phải thay đổi trạng thái vận đơn.
  if (body['Type'] !== 'switch_status') return null;
  const rawCode = text(body['Status'], 'Status', 50);
  return {
    carrierCode: 'GHN',
    trackingNumber: text(body['OrderCode'], 'OrderCode'),
    clientReference: optionalText(body['ClientOrderCode'], 100),
    rawCode,
    eventTime: parseCarrierTime(body['Time'], 'Time'),
    reason: optionalText(body['Reason']),
    mapping: GHN_STATUS[rawCode] ?? { kind: 'UNMAPPED' },
  };
}

export function normalizeGhtkEvent(payload: unknown): NormalizedCarrierEvent {
  const body = obj(payload);
  // Dạng form-urlencoded gửi số dưới dạng chuỗi.
  const idRaw = body['status_id'];
  const id = typeof idRaw === 'string' ? Number(idRaw) : idRaw;
  if (typeof id !== 'number' || !Number.isInteger(id))
    throw new CarrierEventInvalidError('Invalid status_id.');
  return {
    carrierCode: 'GHTK',
    trackingNumber: text(body['label_id'], 'label_id'),
    clientReference: optionalText(body['partner_id'], 100),
    rawCode: String(id),
    eventTime: parseCarrierTime(body['action_time'], 'action_time'),
    reason: optionalText(body['reason']),
    mapping: GHTK_STATUS[id] ?? { kind: 'UNMAPPED' },
  };
}

/** Viettel Post Partner webhook payload (DATA.ORDER_NUMBER/REFERENCE/STATUS/STATUSDATE). */
export function normalizeViettelPostEvent(
  payload: unknown,
): NormalizedCarrierEvent {
  const body = obj(payload);
  const data = obj(body['DATA']);
  const statusValue = data['ORDER_STATUS'];
  const statusCode =
    typeof statusValue === 'number'
      ? statusValue
      : typeof statusValue === 'string' && /^\d{1,4}$/.test(statusValue)
        ? Number(statusValue)
        : Number.NaN;
  if (!Number.isInteger(statusCode))
    throw new CarrierEventInvalidError('Invalid ORDER_STATUS.');
  const rawCode = String(statusCode);
  const mapping: Mapping =
    statusCode === 101 || statusCode === 107 || statusCode === 201
      ? status('CANCELLED')
      : statusCode === 501
        ? status('DELIVERED')
        : statusCode === 503 || statusCode === 504
          ? status('RETURNED')
          : { kind: 'UNMAPPED' };
  return {
    carrierCode: 'VIETTEL_POST',
    trackingNumber: text(data['ORDER_NUMBER'], 'ORDER_NUMBER'),
    clientReference: optionalText(data['ORDER_REFERENCE'], 100),
    rawCode,
    eventTime: parseCarrierTime(data['ORDER_STATUSDATE'], 'ORDER_STATUSDATE'),
    reason: optionalText(data['ORDER_STATUSNAME']),
    mapping,
  };
}

/** Mock 3PL simulator callback v1 (apps/mock3pl); already uses ORCA standard status names. */
const MOCK_STATUS: Readonly<Record<string, Mapping>> = {
  IN_TRANSIT: status('IN_TRANSIT'),
  DELIVERED: status('DELIVERED'),
  DELIVERY_FAILED: status('DELIVERY_FAILED'),
  RETURNING: status('RETURNING'),
  RETURNED: status('RETURNED'),
  CANCELLED: status('CANCELLED'),
};
const MOCK_FIELDS = [
  'version',
  'eventId',
  'carrierCode',
  'packageRef',
  'waybill',
  'status',
  'occurredAt',
];

export function normalizeMockEvent(payload: unknown): NormalizedCarrierEvent {
  const body = obj(payload);
  const keys = Object.keys(body);
  if (
    body['version'] !== 1 ||
    keys.length !== MOCK_FIELDS.length ||
    !keys.every((key) => MOCK_FIELDS.includes(key))
  )
    throw new CarrierEventInvalidError('Unsupported simulator callback.');
  const carrier = body['carrierCode'];
  if (carrier !== 'GHN' && carrier !== 'GHTK' && carrier !== 'VIETTEL_POST')
    throw new CarrierEventInvalidError('Invalid carrierCode.');
  const rawCode = text(body['status'], 'status', 50);
  const occurredAt = text(body['occurredAt'], 'occurredAt', 40);
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(occurredAt))
    throw new CarrierEventInvalidError('Invalid occurredAt.');
  return {
    carrierCode: carrier,
    trackingNumber: text(body['waybill'], 'waybill'),
    clientReference: optionalText(body['packageRef'], 100),
    rawCode,
    eventTime: parseCarrierTime(occurredAt, 'occurredAt'),
    reason: null,
    mapping: MOCK_STATUS[rawCode] ?? { kind: 'UNMAPPED' },
  };
}

export function normalizeCarrierEvent(
  carrierCode: string,
  payload: unknown,
): NormalizedCarrierEvent | null {
  switch (carrierCode.toUpperCase()) {
    case 'GHN':
      return normalizeGhnEvent(payload);
    case 'GHTK':
      return normalizeGhtkEvent(payload);
    case 'VIETTEL_POST':
      return normalizeViettelPostEvent(payload);
    default:
      throw new CarrierEventInvalidError('Unsupported carrier.');
  }
}

/** Khoá lũy đẳng (spec §4.3 / §11.2): sha256(carrier|tracking|rawCode|eventTimeISO). */
export function trackingEventDedupeKey(event: NormalizedCarrierEvent): string {
  return createHash('sha256')
    .update(
      [
        event.carrierCode,
        event.trackingNumber,
        event.rawCode,
        event.eventTime.toISOString(),
      ].join('|'),
    )
    .digest('hex');
}
