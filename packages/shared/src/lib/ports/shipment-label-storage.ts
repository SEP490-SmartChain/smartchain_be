/** Internal artifact port; callers must authorize seller/warehouse before returning bytes. */
export abstract class ShipmentLabelStorage {
  abstract put(key: string, label: Uint8Array): Promise<void>;
  abstract get(key: string): Promise<Uint8Array>;
}

export type ShipmentLabelFormat = 'pdf' | 'html';

/** Largest label artifact the port stores or returns. */
export const SHIPMENT_LABEL_MAX_BYTES = 4 * 1024 * 1024;

/** PDF labels are recognised by their magic header; GHN's A5 label is a printable HTML page. */
export function shipmentLabelFormat(
  bytes: Uint8Array,
): ShipmentLabelFormat | null {
  const head = Buffer.from(bytes.subarray(0, 64)).toString('latin1');
  if (head.startsWith('%PDF-')) return 'pdf';
  if (/^\s*<(?:!doctype html|html|head|body)/i.test(head)) return 'html';
  return null;
}

/** Object key for a shipment label; the extension always matches the stored format. */
export function shipmentLabelKey(
  tenantId: string,
  shipmentId: string,
  format: ShipmentLabelFormat,
): string {
  return `shipment-labels/${tenantId}/${shipmentId}.${format}`;
}
