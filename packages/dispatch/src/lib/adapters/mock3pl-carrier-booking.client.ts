import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentEnvironment } from '@prisma/client';
import type { CarrierResolution } from '../domain/dispatch-state';
import { bookingError } from '../domain/carrier-booking.errors';
import {
  CarrierBookingClient,
  CarrierBookingHttpClient,
  type CarrierBookingAccount,
  type CarrierWaybill,
  type PackedCarrierParcel,
} from '../ports/carrier-booking.client';
import { RealCarrierBookingClient } from './real-carrier-booking.client';
import { fetchPdfLabel, record } from './carrier-http.util';

// Mirrors the simulator's waybill format; dispatch must not import from apps/mock3pl.
const WAYBILL = /^(GHN|GHTK|VIETTEL_POST)-[a-f0-9]{20}$/;

/**
 * Adapter for the separate `apps/mock3pl` simulator (Report3 Appendix A failover demo).
 * It is a real HTTP integration with a configured service, not an in-process fake:
 * injected faults, timeouts and absence come from the simulator's durable Redis state.
 * Only SANDBOX accounts may use it; the router refuses PRODUCTION.
 */
@Injectable()
export class Mock3plCarrierBookingClient extends CarrierBookingClient {
  constructor(
    private readonly http: CarrierBookingHttpClient,
    private readonly config: ConfigService,
  ) {
    super();
  }
  private settings(account: CarrierBookingAccount) {
    if (account.environment !== DeploymentEnvironment.SANDBOX)
      throw bookingError('SIMULATOR_FORBIDDEN_IN_PRODUCTION', 'VALIDATION');
    const raw = this.config.get<string>('DISPATCH_MOCK3PL_URL') ?? '';
    const token = this.config.get<string>('DISPATCH_MOCK3PL_TOKEN') ?? '';
    const scenarioId =
      this.config.get<string>('DISPATCH_MOCK3PL_SCENARIO') ?? '';
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw bookingError('SIMULATOR_NOT_CONFIGURED', 'VALIDATION');
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !token ||
      /[\r\n]/.test(token) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(scenarioId)
    )
      throw bookingError('SIMULATOR_NOT_CONFIGURED', 'VALIDATION');
    // Stable, non-secret account reference: never send the platform credential itself.
    const accountRef = createHash('sha256')
      .update(`${account.carrier}:${account.baseUrl}:${account.apiToken}`)
      .digest('hex')
      .slice(0, 32);
    return {
      base: `${url.href.replace(/\/+$/, '')}/v1`,
      headers: { 'x-mock-token': token, 'Content-Type': 'application/json' },
      scenarioId,
      accountRef,
    };
  }
  private waybill(value: unknown, reference: string): CarrierWaybill {
    if (typeof value !== 'string' || !WAYBILL.test(value))
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
    return { trackingNumber: value, reference };
  }
  private chargedFee(value: unknown): { chargedFeeVnd?: string } {
    // v1 simulator responses predate charged fees; retain lookup compatibility with those records.
    if (value === undefined) return {};
    if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value))
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
    return { chargedFeeVnd: value };
  }
  override async create(
    account: CarrierBookingAccount,
    parcel: PackedCarrierParcel,
  ): Promise<CarrierWaybill> {
    const s = this.settings(account);
    if (
      !(
        (parcel.status === 'PACKED' && parcel.contentsVerified === true) ||
        (parcel.status === 'AUTHORIZED_RETURN' &&
          parcel.contentsVerified === false &&
          typeof parcel.returnOrderId === 'string' &&
          parcel.reference === `orca-r-${parcel.returnOrderId}`)
      )
    )
      throw bookingError('PACKED_EVIDENCE_REQUIRED');
    const response = await this.http.request({
      method: 'POST',
      url: `${s.base}/carriers/${account.carrier}/shipments`,
      headers: s.headers,
      data: {
        scenarioId: s.scenarioId,
        accountRef: s.accountRef,
        packageRef: parcel.reference,
        weightGram: parcel.weightG,
        lengthCm: parcel.lengthCm.toFixed(2),
        widthCm: parcel.widthCm.toFixed(2),
        heightCm: parcel.heightCm.toFixed(2),
        codVnd: parcel.codVnd,
        originProvince: parcel.sender.province,
        destinationProvince: parcel.recipient.province,
      },
    });
    // 503 = injected rejection before commit (no label); 408/5xx other = uncertain.
    if (response.status === 503)
      throw bookingError('CARRIER_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE');
    if (response.status === 408 || response.status >= 500)
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_UNAVAILABLE');
    if (response.status === 409)
      throw bookingError('CARRIER_REFERENCE_EXISTS', 'CONFLICT');
    if (response.status < 200 || response.status >= 300)
      throw bookingError('CARRIER_REJECTED', 'DEPENDENCY_RESPONSE');
    const body = record(response.data);
    if (body?.['packageRef'] !== parcel.reference)
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
    return {
      ...this.waybill(body['waybill'], parcel.reference),
      ...this.chargedFee(body['chargedFeeVnd']),
    };
  }

  override async track(account: CarrierBookingAccount, trackingNumber: string) {
    const s = this.settings(account);
    const response = await this.http.request({
      method: 'GET',
      url: `${s.base}/tracking/${encodeURIComponent(trackingNumber)}`,
      headers: s.headers,
      params: { scenarioId: s.scenarioId },
    });
    const body = record(response.data);
    if (
      response.status !== 200 ||
      body?.['trackingNumber'] !== trackingNumber ||
      typeof body['status'] !== 'string' ||
      typeof body['eventTime'] !== 'string' ||
      !Number.isFinite(Date.parse(body['eventTime']))
    )
      throw bookingError('TRACKING_EVIDENCE_REQUIRED', 'DEPENDENCY_RESPONSE');
    return {
      trackingNumber,
      status: body['status'],
      eventCode: body['status'],
      eventTime: new Date(body['eventTime']).toISOString(),
    };
  }
  override async lookup(
    account: CarrierBookingAccount,
    reference: string,
  ): Promise<CarrierWaybill> {
    const result = await this.resolve(account, reference);
    if (result.kind !== 'FOUND')
      throw bookingError('LOOKUP_UNRESOLVED', 'DEPENDENCY_RESPONSE');
    return {
      trackingNumber: result.trackingNumber,
      reference,
      ...(result.chargedFeeVnd ? { chargedFeeVnd: result.chargedFeeVnd } : {}),
    };
  }
  override async resolve(
    account: CarrierBookingAccount,
    reference: string,
  ): Promise<CarrierResolution> {
    const s = this.settings(account);
    let response: { status: number; data: unknown };
    try {
      response = await this.http.request({
        method: 'GET',
        url: `${s.base}/carriers/${account.carrier}/shipments`,
        headers: s.headers,
        params: {
          scenarioId: s.scenarioId,
          accountRef: s.accountRef,
          packageRef: reference,
        },
      });
    } catch {
      return { kind: 'UNRESOLVED', reason: 'DISPATCH.LOOKUP_UNRESOLVED' };
    }
    const body = record(response.data);
    if (response.status !== 200 || typeof body?.['found'] !== 'boolean')
      return { kind: 'UNRESOLVED', reason: 'DISPATCH.LOOKUP_UNRESOLVED' };
    // The simulator contract documents found=false as proof of no committed label.
    if (body['found'] === false)
      return { kind: 'ABSENT', evidenceCode: 'MOCK3PL_LOOKUP_NOT_FOUND' };
    const shipment = record(body['shipment']);
    if (
      shipment?.['packageRef'] !== reference ||
      typeof shipment['waybill'] !== 'string' ||
      !WAYBILL.test(shipment['waybill'])
    )
      return {
        kind: 'UNRESOLVED',
        reason: 'DISPATCH.LOOKUP_REFERENCE_MISMATCH',
      };
    try {
      return {
        kind: 'FOUND',
        trackingNumber: shipment['waybill'],
        ...this.chargedFee(shipment['chargedFeeVnd']),
      };
    } catch {
      return {
        kind: 'UNRESOLVED',
        reason: 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN',
      };
    }
  }
  override async label(
    account: CarrierBookingAccount,
    trackingNumber: string,
  ): Promise<Uint8Array> {
    const s = this.settings(account);
    this.waybill(trackingNumber, '');
    return fetchPdfLabel(
      `${s.base}/labels/${encodeURIComponent(trackingNumber)}/pdf`,
      {
        headers: { 'x-mock-token': s.headers['x-mock-token'] },
        params: { scenarioId: s.scenarioId },
        maxBytes: 1024 * 1024,
      },
    );
  }
  override async cancel(
    account: CarrierBookingAccount,
    trackingNumber: string,
    reference?: string,
  ): Promise<void> {
    const s = this.settings(account);
    this.waybill(trackingNumber, reference ?? '');
    if (!reference || !/^[a-zA-Z0-9_-]{1,64}$/.test(reference))
      throw bookingError('CANCELLATION_REFERENCE_REQUIRED', 'VALIDATION');
    const response = await this.http.request({
      method: 'POST',
      url: `${s.base}/carriers/${account.carrier}/cancel`,
      headers: s.headers,
      data: {
        scenarioId: s.scenarioId,
        accountRef: s.accountRef,
        packageRef: reference,
      },
    });
    // 503 = injected rejection before commit (still cancellable later); 408/5xx = the
    // carrier may have cancelled, so callers must record CANCEL_UNKNOWN, not restore stock.
    if (response.status === 503)
      throw bookingError('CARRIER_UNAVAILABLE', 'DEPENDENCY_UNAVAILABLE');
    if (response.status === 408 || response.status >= 500)
      throw bookingError(
        'CANCELLATION_OUTCOME_UNCERTAIN',
        'DEPENDENCY_UNAVAILABLE',
      );
    if (response.status === 409)
      throw bookingError('CANCELLATION_HANDOVER_STARTED', 'CONFLICT');
    if (response.status < 200 || response.status >= 300)
      throw bookingError('CANCELLATION_UNCONFIRMED', 'DEPENDENCY_RESPONSE');
    const body = record(response.data);
    if (
      body?.['packageRef'] !== reference ||
      body['waybill'] !== trackingNumber ||
      body['status'] !== 'CANCELLED'
    )
      throw bookingError(
        'CANCELLATION_OUTCOME_UNCERTAIN',
        'DEPENDENCY_RESPONSE',
      );
  }
}

/**
 * Chooses the transport per booking. Real GHN/GHTK by default; the simulator only when
 * DISPATCH_CARRIER_TRANSPORT=MOCK3PL and the account is SANDBOX (never PRODUCTION).
 */
@Injectable()
export class RoutingCarrierBookingClient extends CarrierBookingClient {
  constructor(
    private readonly real: RealCarrierBookingClient,
    private readonly simulator: Mock3plCarrierBookingClient,
    private readonly config: ConfigService,
  ) {
    super();
  }
  private pick(account: CarrierBookingAccount): CarrierBookingClient {
    const transport =
      this.config.get<string>('DISPATCH_CARRIER_TRANSPORT') ?? 'CARRIER';
    if (transport === 'CARRIER') return this.real;
    if (transport !== 'MOCK3PL')
      throw bookingError('INVALID_TRANSPORT', 'VALIDATION');
    if (account.environment !== DeploymentEnvironment.SANDBOX)
      throw bookingError('SIMULATOR_FORBIDDEN_IN_PRODUCTION', 'VALIDATION');
    return this.simulator;
  }
  override async track(a: CarrierBookingAccount, tracking: string) {
    return this.pick(a).track(a, tracking);
  }
  override async resolve(a: CarrierBookingAccount, ref: string) {
    return this.pick(a).resolve(a, ref);
  }
  override async label(a: CarrierBookingAccount, tracking: string) {
    return this.pick(a).label(a, tracking);
  }
  override async create(a: CarrierBookingAccount, parcel: PackedCarrierParcel) {
    return this.pick(a).create(a, parcel);
  }
  override async lookup(a: CarrierBookingAccount, ref: string) {
    return this.pick(a).lookup(a, ref);
  }
  override async cancel(
    a: CarrierBookingAccount,
    tracking: string,
    reference?: string,
  ) {
    return this.pick(a).cancel(a, tracking, reference);
  }
}
