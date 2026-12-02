/**
 * Prefix dispatch sends to carriers as the customer order code of a reverse parcel
 * (`orca-r-<returnOrderId>`, see dispatch.repository); carriers print it on the label.
 */
const RETURN_PARCEL_REFERENCE_PREFIX = 'orca-r-';

/**
 * GHTK waybills are `S<shop>.<route>.<number>` (e.g. `S22439161.BO.1250057842`), but the
 * barcode GHTK prints on its own label encodes only `<number>`; the shop code is printed
 * as text beside the sender. Capture that printed number so a scanned label matches.
 */
const GHTK_WAYBILL = /^S\d+\.[A-Z]+\.(\d+)$/i;

export interface ReturnParcelScanTarget {
  readonly returnOrderId: string;
  /** Waybills of this return only: reverse shipments and, for failed delivery, the original. */
  readonly waybills: readonly string[];
}

function acceptedCodes(target: ReturnParcelScanTarget): string[] {
  const codes = [
    target.returnOrderId,
    RETURN_PARCEL_REFERENCE_PREFIX + target.returnOrderId,
  ];
  for (const waybill of target.waybills) {
    codes.push(waybill);
    const printed = GHTK_WAYBILL.exec(waybill)?.[1];
    if (printed) codes.push(printed);
  }
  return codes.map((c) => c.toUpperCase());
}

/**
 * Physical arrival accepts the return reference (bare or as the `orca-r-` customer order
 * code printed on the label), a full waybill, or the number in a GHTK label barcode.
 * Matching is limited to this return's own codes, so the short form cannot hit another parcel.
 */
export function matchesReturnParcelScan(
  scan: string,
  target: ReturnParcelScanTarget,
): boolean {
  const value = scan.trim().toUpperCase();
  return value !== '' && acceptedCodes(target).includes(value);
}
