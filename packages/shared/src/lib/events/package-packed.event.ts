import type { DomainEvent } from './index';

export const PACKAGE_PACKED_EVENT = 'package.packed';
export interface PackagePackedPayloadV1 {
  readonly version: 1;
  /** Existing schema stores one package as PackingRecord; do not invent another parcel identity. */
  readonly packageId: string;
  readonly fulfillmentOrderId: string;
  readonly warehouseId: string;
  readonly weightGram: number;
  readonly dims: {
    readonly lengthCm: string;
    readonly widthCm: string;
    readonly heightCm: string;
  };
  /** Exact integer VND, serialized as a decimal string; only authorized finance/rating consumers. */
  readonly codAmount: string;
}
export type PackagePackedEventV1 = DomainEvent<PackagePackedPayloadV1> & {
  readonly eventType: typeof PACKAGE_PACKED_EVENT;
};
