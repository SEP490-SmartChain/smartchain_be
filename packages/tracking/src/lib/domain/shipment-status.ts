/**
 * Máy trạng thái vận đơn chuẩn hoá (ORCA_P5_Spec §11.3, BR-27, mục 6.9 SRS).
 * Hàm thuần, không I/O: worker truyền trạng thái hiện tại + sự kiện mới và nhận quyết định.
 */
export const STANDARD_SHIPMENT_STATUSES = [
  'LABEL_CREATED',
  'PICKED_UP',
  'IN_TRANSIT',
  'DELIVERED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
] as const;

export type StandardShipmentStatus =
  (typeof STANDARD_SHIPMENT_STATUSES)[number];

const TRANSITIONS: Readonly<
  Record<StandardShipmentStatus, readonly StandardShipmentStatus[]>
> = {
  // Hãng có thể bỏ qua trạng thái trung gian (trả hàng không qua giao thất bại, mất callback "picked"):
  // cho phép nhảy tiến để vận đơn không kẹt. Khớp migration 20261115090000.
  LABEL_CREATED: [
    'PICKED_UP',
    'IN_TRANSIT',
    'DELIVERED',
    'DELIVERY_FAILED',
    'CANCELLED',
  ],
  PICKED_UP: [
    'IN_TRANSIT',
    'DELIVERED',
    'DELIVERY_FAILED',
    'RETURNING',
    'RETURNED',
  ],
  IN_TRANSIT: ['DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED'],
  DELIVERY_FAILED: ['IN_TRANSIT', 'DELIVERED', 'RETURNING', 'RETURNED'],
  RETURNING: ['RETURNED'],
  DELIVERED: [],
  RETURNED: [],
  CANCELLED: [],
};

export type TransitionDecision =
  | { readonly apply: true }
  | {
      readonly apply: false;
      readonly reason: 'STALE_EVENT' | 'SAME_STATUS' | 'INVALID_TRANSITION';
    };

export function isStandardShipmentStatus(
  value: string,
): value is StandardShipmentStatus {
  return (STANDARD_SHIPMENT_STATUSES as readonly string[]).includes(value);
}

export function isTerminalShipmentStatus(
  status: StandardShipmentStatus,
): boolean {
  return TRANSITIONS[status].length === 0;
}

/**
 * Quyết định có áp dụng sự kiện hay không. Thứ tự kiểm tra: sự kiện cũ hơn sự kiện đã áp (BR-27)
 * → cùng trạng thái → chuyển trạng thái không hợp lệ. Sự kiện bị bỏ qua vẫn phải được lưu làm bằng chứng.
 */
export function decideTransition(input: {
  readonly current: StandardShipmentStatus;
  readonly next: StandardShipmentStatus;
  readonly eventTime: Date;
  readonly lastEventAt: Date | null;
}): TransitionDecision {
  if (input.lastEventAt && input.eventTime < input.lastEventAt)
    return { apply: false, reason: 'STALE_EVENT' };
  if (input.current === input.next)
    return { apply: false, reason: 'SAME_STATUS' };
  if (!TRANSITIONS[input.current].includes(input.next))
    return { apply: false, reason: 'INVALID_TRANSITION' };
  return { apply: true };
}

/** `shipment.returned` chỉ phát một lần: khi lần đầu vào RETURNING, hoặc RETURNED nếu hãng bỏ qua RETURNING. */
export function entersReturnFlow(
  from: StandardShipmentStatus,
  to: StandardShipmentStatus,
): boolean {
  if (to === 'RETURNING') return true;
  return to === 'RETURNED' && from !== 'RETURNING';
}
