export interface ReturnStockScanInput {
  readonly binScan: string;
  readonly skuScan?: string;
  readonly lotScan?: string;
}

export interface ReturnStockScanTarget {
  readonly binCode: string;
  readonly binBarcode: string | null;
  readonly sku: string;
  readonly productBarcode: string | null;
  readonly lotCode: string;
}

/**
 * Restocking a return physically confirms only the destination bin. The product and original lot
 * already come from the reviewed return line's item-lot provenance (BR-29), so product and lot
 * scans are optional cross-checks. A product scan may be the seller SKU or the packaging barcode.
 */
export function matchesReturnStockScan(
  input: ReturnStockScanInput,
  target: ReturnStockScanTarget,
): boolean {
  const binMatches =
    input.binScan === target.binCode ||
    (target.binBarcode !== null && input.binScan === target.binBarcode);
  const productMatches =
    input.skuScan === undefined ||
    input.skuScan === target.sku ||
    (target.productBarcode !== null && input.skuScan === target.productBarcode);
  const lotMatches =
    input.lotScan === undefined || input.lotScan === target.lotCode;
  return binMatches && productMatches && lotMatches;
}
