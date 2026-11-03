/** Internal artifact port; callers must authorize seller/warehouse before returning bytes. */
export abstract class ShipmentLabelStorage {
  abstract put(key: string, pdf: Uint8Array): Promise<void>;
  abstract get(key: string): Promise<Uint8Array>;
}
