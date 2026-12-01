import type { DeploymentEnvironment } from '@prisma/client';
import type { CarrierResolution } from '../domain/dispatch-state';

export type BookingCarrier = 'GHN' | 'GHTK' | 'VIETTEL_POST';
/** Prepared by the authorized caller from a platform account, never a public request body. */
export interface CarrierBookingAccount {
  readonly carrier: BookingCarrier;
  readonly environment: DeploymentEnvironment;
  readonly baseUrl: string;
  readonly apiToken: string;
  readonly shopId?: string;
  readonly partnerCode?: string;
}
export interface CarrierParty {
  readonly pickupAddressId?: string;
  readonly name: string;
  readonly phone: string;
  readonly address: string;
  readonly province: string;
  readonly district?: string;
  readonly ward: string;
  readonly newAddress: boolean;
}
/** Core callers load verified outbound or measured authorized-return evidence from DB. */
export interface PackedCarrierParcel {
  readonly deliveryNote?: string;
  readonly reference: string;
  readonly status: 'PACKED' | 'AUTHORIZED_RETURN';
  readonly returnOrderId?: string;
  readonly contentsVerified: boolean;
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly codVnd: string;
  readonly declaredValueVnd: string;
  readonly content: string;
  readonly sender: CarrierParty;
  readonly recipient: CarrierParty;
  readonly serviceCode: string;
}
export interface CarrierWaybill {
  readonly trackingNumber: string;
  readonly reference: string;
  readonly chargedFeeVnd?: string;
}
export interface CarrierTrackingUpdate {
  readonly trackingNumber: string;
  readonly status: string;
  readonly eventCode: string;
  readonly eventTime: string;
}
export abstract class CarrierBookingClient {
  async track(
    _account: CarrierBookingAccount,
    _trackingNumber: string,
  ): Promise<CarrierTrackingUpdate> {
    throw new Error('DISPATCH.TRACKING_UNSUPPORTED');
  }

  abstract resolve(
    account: CarrierBookingAccount,
    reference: string,
  ): Promise<CarrierResolution>;
  abstract label(
    account: CarrierBookingAccount,
    trackingNumber: string,
  ): Promise<Uint8Array>;
  abstract create(
    account: CarrierBookingAccount,
    parcel: PackedCarrierParcel,
  ): Promise<CarrierWaybill>;
  abstract lookup(
    account: CarrierBookingAccount,
    reference: string,
  ): Promise<CarrierWaybill>;
  /**
   * Resolves only when the carrier positively confirms cancellation. `reference` is the
   * persisted stable package reference; carriers that cancel by waybill ignore it.
   */
  abstract cancel(
    account: CarrierBookingAccount,
    trackingNumber: string,
    reference?: string,
  ): Promise<void>;
}
export interface BookingHttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly params?: Readonly<Record<string, string>>;
  readonly data?: unknown;
  readonly timeoutMs?: number;
}
export abstract class CarrierBookingHttpClient {
  abstract request(
    input: BookingHttpRequest,
  ): Promise<{ status: number; data: unknown }>;
}
