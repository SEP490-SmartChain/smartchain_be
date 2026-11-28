import type { AutoCodView, AutoParcelCodView } from './excel-ship-policy';

interface AutoCodChild {
  readonly id: string;
  readonly status: string;
  readonly goodsDueVnd: string;
  readonly packingVersion: number | null;
}

export interface AutoCodShipment {
  readonly id: string;
  readonly fulfillmentOrderId: string;
  readonly bookingState: string;
  readonly active: boolean;
  readonly direction: string;
  readonly deliveredAt: Date | null;
  readonly codVnd: string | null;
  readonly snapshot: unknown;
  readonly failureCode: string | null;
  readonly autoCodHeldAt: Date | null;
  readonly autoCodApprovedAt: Date | null;
}

const WHOLE_VND = /^(0|[1-9][0-9]{0,11})$/;
const REPRICE_REQUIRED = new Set([
  'DISPATCH.AUTO_COD_CANDIDATE_REJECTED',
  'DISPATCH.AUTO_COD_REPRICE_REQUIRED',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parcelView(
  child: AutoCodChild,
  shipment: AutoCodShipment | undefined,
  orderVersion: number,
  now: number,
): AutoParcelCodView {
  const pending = {
    goodsDueVnd: child.goodsDueVnd,
    quotedFeeVnd: null,
    finalCodVnd: null,
    approvalShipmentId: null,
  };
  const snapshot = shipment?.snapshot;
  if (!isRecord(snapshot) || snapshot['version'] !== 3 || !shipment)
    return pending;
  const freeze = snapshot['autoCodFreeze'];
  if (!isRecord(freeze)) return pending;
  const { goodsDueVnd, quotedFeeVnd, finalCodVnd, expiresAt } = freeze;
  if (
    typeof goodsDueVnd !== 'string' ||
    goodsDueVnd !== child.goodsDueVnd ||
    typeof quotedFeeVnd !== 'string' ||
    ![goodsDueVnd, quotedFeeVnd].every((amount) => WHOLE_VND.test(amount)) ||
    typeof finalCodVnd !== 'string' ||
    finalCodVnd !== (BigInt(goodsDueVnd) + BigInt(quotedFeeVnd)).toString() ||
    finalCodVnd !== shipment.codVnd ||
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt))
  )
    return pending;

  let approvalShipmentId: string | null = null;
  if (!shipment.deliveredAt && shipment.bookingState === 'INTENT') {
    if (
      freeze['orderVersion'] !== orderVersion ||
      child.packingVersion === null ||
      freeze['packingVersion'] !== child.packingVersion ||
      (shipment.failureCode && REPRICE_REQUIRED.has(shipment.failureCode))
    )
      return pending;
    if (shipment.autoCodHeldAt && !shipment.autoCodApprovedAt)
      approvalShipmentId = shipment.id;
    if (!approvalShipmentId && Date.parse(expiresAt) <= now) return pending;
  }
  return { goodsDueVnd, quotedFeeVnd, finalCodVnd, approvalShipmentId };
}

export function readAutoCod(
  originalGoodsDueVnd: string,
  orderVersion: number,
  isOrderCancelled: boolean,
  children: readonly AutoCodChild[],
  shipments: readonly AutoCodShipment[],
  now: number,
): { order: AutoCodView; parcels: ReadonlyMap<string, AutoParcelCodView> } {
  const parcels = new Map<string, AutoParcelCodView>();
  for (const child of children) {
    const outbound = shipments.filter(
      (row) =>
        row.fulfillmentOrderId === child.id && row.direction === 'OUTBOUND',
    );
    const delivered = outbound.find((row) => row.deliveredAt !== null);
    if (!delivered && (isOrderCancelled || child.status === 'CANCELLED'))
      continue;
    const active = outbound.find(
      (row) =>
        row.active &&
        row.bookingState !== 'CANCELLED' &&
        row.bookingState !== 'FAILED',
    );
    parcels.set(
      child.id,
      parcelView(child, delivered ?? active, orderVersion, now),
    );
  }
  const parcelCount = children.length || isOrderCancelled ? parcels.size : null;
  const fixed = [...parcels.values()].flatMap((parcel) =>
    parcel.finalCodVnd !== null && parcel.approvalShipmentId === null
      ? [BigInt(parcel.finalCodVnd)]
      : [],
  );
  const fixedCodSubtotalVnd = fixed
    .reduce((sum, cod) => sum + cod, 0n)
    .toString();
  const goodsDueVnd =
    parcelCount === null
      ? originalGoodsDueVnd
      : [...parcels.values()]
          .reduce((sum, parcel) => sum + BigInt(parcel.goodsDueVnd), 0n)
          .toString();
  const isFinal = parcelCount !== null && parcelCount === fixed.length;
  return {
    parcels,
    order: {
      state: isFinal ? 'FINAL' : fixed.length > 0 ? 'PARTIAL' : 'PENDING',
      goodsDueVnd,
      fixedParcelCount: fixed.length,
      parcelCount,
      fixedCodSubtotalVnd,
      finalOrderCodVnd: isFinal ? fixedCodSubtotalVnd : null,
    },
  };
}
