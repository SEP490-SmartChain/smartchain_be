const GHTK_TRACKING_PATTERN =
  /^S\d+\.[A-Z][A-Z0-9-]*(?:\.[A-Z0-9-]+)*\.(\d{6,})$/i;

export interface ReturnParcelScanTarget {
  readonly returnOrderId: string;
  readonly reverseTrackingNumbers: readonly string[];
  readonly originalTrackingNumber?: string | null;
  readonly isFailedDelivery: boolean;
}

/**
 * Strips ASCII control characters and zero-width markers, then trims outer whitespace.
 */
export function normalizeReturnParcelScan(raw: string): string {
  let stripped = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (
      code <= 0x1f ||
      code === 0x7f ||
      code === 0x200b ||
      code === 0x200c ||
      code === 0x200d ||
      code === 0xfeff
    ) {
      continue;
    }
    stripped += ch;
  }
  return stripped.trim();
}

/**
 * Extracts the GHTK numeric order suffix from `S<shop>.<route>.<number>` waybills.
 */
export function extractGhtkOrderNumber(trackingNumber: string): string | null {
  const cleaned = normalizeReturnParcelScan(trackingNumber);
  if (cleaned.length === 0) {
    return null;
  }
  const match = GHTK_TRACKING_PATTERN.exec(cleaned);
  return match?.[1] ?? null;
}

/**
 * Matches a scanned parcel barcode/QR string against accepted return identifiers
 * (returnOrderId, `orca-r-<returnOrderId>`, reverse waybills, GHTK order numbers,
 * and outbound waybill for FAILED_DELIVERY returns), case-insensitively.
 */
export function matchesReturnParcelScan(
  parcelScan: string,
  target: ReturnParcelScanTarget,
): boolean {
  const cleanScan = normalizeReturnParcelScan(parcelScan);
  if (cleanScan.length === 0) {
    return false;
  }

  const normalizedScan = cleanScan.toLowerCase();
  const normalizedId = normalizeReturnParcelScan(
    target.returnOrderId,
  ).toLowerCase();
  if (
    normalizedId.length > 0 &&
    (normalizedScan === normalizedId ||
      normalizedScan === `orca-r-${normalizedId}`)
  ) {
    return true;
  }

  const candidateTrackings: string[] = [...target.reverseTrackingNumbers];
  if (target.isFailedDelivery && target.originalTrackingNumber) {
    candidateTrackings.push(target.originalTrackingNumber);
  }

  for (const tracking of candidateTrackings) {
    const cleanTracking = normalizeReturnParcelScan(tracking);
    if (cleanTracking.length === 0) {
      continue;
    }
    if (cleanTracking.toLowerCase() === normalizedScan) {
      return true;
    }
    const ghtkOrderNumber = extractGhtkOrderNumber(cleanTracking);
    if (
      ghtkOrderNumber !== null &&
      ghtkOrderNumber.toLowerCase() === normalizedScan
    ) {
      return true;
    }
  }

  return false;
}
