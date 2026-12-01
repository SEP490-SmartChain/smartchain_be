import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApplicationError } from '@orca/shared';
import { fetchPdfLabel, record } from './carrier-http.util';
import type { CarrierResolution } from '../domain/dispatch-state';
import { CARRIER_DEFAULT_ENDPOINTS } from '@orca/catalog';
import { bookingError } from '../domain/carrier-booking.errors';
import {
  CarrierBookingClient,
  CarrierBookingHttpClient,
  type CarrierBookingAccount,
  type PackedCarrierParcel,
  type CarrierWaybill,
  type CarrierParty,
  type BookingHttpRequest,
} from '../ports/carrier-booking.client';

function boundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= max
  );
}
function reference(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,50}$/.test(value))
    throw bookingError('INVALID_PACKAGE_REFERENCE', 'VALIDATION');
}
function party(value: CarrierParty): void {
  if (
    !value ||
    !boundedText(value.name, 512) ||
    !boundedText(value.address, 1024) ||
    !boundedText(value.province, 200) ||
    !boundedText(value.ward, 200) ||
    typeof value.phone !== 'string' ||
    !/^(?:\+84|0)[0-9]{9,10}$/.test(value.phone) ||
    typeof value.newAddress !== 'boolean' ||
    (!value.newAddress && !boundedText(value.district, 200))
  )
    throw bookingError('INVALID_ADDRESS_MAPPING', 'VALIDATION');
}
function amount(value: string, maximum: bigint): number {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,13})$/.test(value) ||
    BigInt(value) > maximum
  )
    throw bookingError('INVALID_PROVIDER_AMOUNT', 'VALIDATION');
  return Number(value); // Provider integer limits are explicitly within Number's exact range.
}
/**
 * GHTK Express (road/fly) rejects orders whose declared value + COD reaches 20,000,000 VND.
 * Not in the public API reference; confirmed by GHTK partner support (2026-08-25).
 */
const GHTK_EXPRESS_VALUE_LIMIT_VND = 20_000_000;
const REJECTION_TEXT_MAX = 200;
/**
 * GHTK order creation routinely takes 7-12s; cutting it off at 8s forces an uncertain
 * outcome and a verification round-trip. Keep lookup/cancel/GHN on the default 8s timeout.
 */
const GHTK_CREATE_TIMEOUT_MS = 20_000;
const GHTK_LABEL_TIMEOUT_MS = 15_000;
/**
 * Bounded operator hint from a carrier rejection body, for logs only (never returned to clients).
 * Long digit runs are masked because carriers echo phone numbers back in validation messages.
 */
function rejectionSummary(body: unknown): {
  carrierCode?: string;
  carrierMessage?: string;
} {
  const data = record(body);
  if (!data) return {};
  const nested = record(data['error']);
  const code = data['code'] ?? nested?.['code'];
  const message = data['message'] ?? nested?.['message'];
  return {
    ...(typeof code === 'string' || typeof code === 'number'
      ? { carrierCode: String(code).slice(0, 50) }
      : {}),
    ...(typeof message === 'string'
      ? {
          carrierMessage: message
            .replace(/\s+/g, ' ')
            .replace(/\d{6,}/g, '***')
            .trim()
            .slice(0, REJECTION_TEXT_MAX),
        }
      : {}),
  };
}
/** Adapters only: no database mutation, retries, fallback, ledger or synthetic success. */
@Injectable()
export class RealCarrierBookingClient extends CarrierBookingClient {
  private readonly logger = new Logger(RealCarrierBookingClient.name);
  constructor(
    private readonly http: CarrierBookingHttpClient,
    private readonly config: ConfigService,
  ) {
    super();
  }
  /** Normalizes a definitive carrier refusal while keeping the carrier's reason in the worker log. */
  private rejected(
    carrier: string,
    reference: string | undefined,
    status: number | undefined,
    body: unknown,
  ): ApplicationError {
    this.logger.warn({
      event: 'carrier_request_rejected',
      code: 'DISPATCH.CARRIER_REJECTED',
      carrier,
      ...(reference ? { bookingRef: reference } : {}),
      ...(status !== undefined ? { httpStatus: status } : {}),
      ...rejectionSummary(body),
    });
    return bookingError('CARRIER_REJECTED', 'DEPENDENCY_RESPONSE');
  }
  override async resolve(
    account: CarrierBookingAccount,
    reference: string,
  ): Promise<CarrierResolution> {
    try {
      const result = await this.lookup(account, reference);
      return {
        kind: 'FOUND',
        trackingNumber: result.trackingNumber,
        ...(result.chargedFeeVnd
          ? { chargedFeeVnd: result.chargedFeeVnd }
          : {}),
      };
    } catch (error) {
      // Not-found/error messages do not prove absence for the original account.
      return {
        kind: 'UNRESOLVED',
        reason:
          error instanceof ApplicationError
            ? error.code
            : 'DISPATCH.LOOKUP_UNRESOLVED',
      };
    }
  }
  override async label(
    account: CarrierBookingAccount,
    trackingNumber: string,
  ): Promise<Uint8Array> {
    const { base, headers } = this.account(account);
    this.waybill(trackingNumber, '');
    let url = base + '/services/label/' + encodeURIComponent(trackingNumber);
    if (account.carrier === 'GHN') {
      const body = await this.call({
        method: 'POST',
        url: base + '/v2/a5/gen-token',
        headers,
        data: { order_codes: [trackingNumber] },
      });
      const token = record(body['data'])?.['token'];
      if (
        body['code'] !== 200 ||
        typeof token !== 'string' ||
        !/^[A-Za-z0-9_-]{1,200}$/.test(token)
      )
        throw bookingError('LABEL_UNAVAILABLE', 'DEPENDENCY_RESPONSE');
      url =
        new URL(base).origin +
        '/a5/public-api/printA5?token=' +
        encodeURIComponent(token);
    } else if (account.carrier === 'VIETTEL_POST') {
      const body = await this.call({
        method: 'POST',
        url: base + '/v2/order/printing-code',
        headers,
        data: {
          EXPIRY_TIME: Date.now() + 5 * 60 * 1000,
          ORDER_ARRAY: [trackingNumber],
        },
      });
      const printCode = body['message'];
      if (
        body['status'] !== 200 ||
        body['error'] !== false ||
        typeof printCode !== 'string' ||
        !/^[A-Za-z0-9_-]{1,200}$/.test(printCode)
      )
        throw bookingError('LABEL_UNAVAILABLE', 'DEPENDENCY_RESPONSE');
      const printHost =
        account.environment === 'SANDBOX'
          ? 'https://dev-release-print.viettelpost.vn'
          : 'https://digitalize.viettelpost.vn';
      url =
        printHost +
        '/DigitalizePrint/report.do?type=1&bill=' +
        encodeURIComponent(printCode) +
        '&showPostage=1';
    }
    return fetchPdfLabel(url, {
      headers:
        account.carrier === 'GHTK' ? headers : { Accept: 'application/pdf' },
      maxBytes: 4 * 1024 * 1024,
      acceptHtml: account.carrier === 'GHN',
      ...(account.carrier === 'GHTK'
        ? { timeoutMs: GHTK_LABEL_TIMEOUT_MS }
        : {}),
    });
  }

  override async track(account: CarrierBookingAccount, trackingNumber: string) {
    const { base, headers } = this.account(account);
    this.waybill(trackingNumber, '');
    const response = await this.call({
      method: 'GET',
      url:
        account.carrier === 'GHN'
          ? base + '/v2/shipping-order/detail'
          : base +
            '/services/shipment/v2/' +
            encodeURIComponent(trackingNumber),
      headers,
      ...(account.carrier === 'GHN'
        ? { params: { order_code: trackingNumber } }
        : {}),
    });
    const data = record(
      account.carrier === 'GHN' ? response['data'] : response['order'],
    );
    if (
      (account.carrier === 'GHN'
        ? response['code'] !== 200
        : response['success'] !== true) ||
      !data ||
      (account.carrier === 'GHN'
        ? data['order_code'] !== trackingNumber
        : data['label_id'] !== trackingNumber)
    )
      throw bookingError('TRACKING_IDENTITY_MISMATCH', 'DEPENDENCY_RESPONSE');
    const code = String(
      account.carrier === 'GHN' ? data['status'] : data['status'],
    );
    const ghn: Record<string, string> = {
      ready_to_pick: 'LABEL_CREATED',
      picking: 'LABEL_CREATED',
      picked: 'PICKED_UP',
      storing: 'IN_TRANSIT',
      transporting: 'IN_TRANSIT',
      sorting: 'IN_TRANSIT',
      delivering: 'OUT_FOR_DELIVERY',
      delivery_fail: 'IN_TRANSIT',
      delivered: 'DELIVERED',
      waiting_to_return: 'RETURNING',
      return: 'RETURNING',
      return_transporting: 'RETURNING',
      return_sorting: 'RETURNING',
      returning: 'RETURNING',
      returned: 'RETURNED',
      cancel: 'CANCELLED',
      exception: 'EXCEPTION',
      lost: 'EXCEPTION',
      damage: 'EXCEPTION',
    };
    // Conservative documented lifecycle states; unknown provider codes stay unresolved.
    const ghtk: Record<string, string> = {
      '1': 'LABEL_CREATED',
      '2': 'LABEL_CREATED',
      '3': 'PICKED_UP',
      '4': 'OUT_FOR_DELIVERY',
      '5': 'DELIVERED',
      '6': 'DELIVERED',
      '20': 'RETURNING',
      '21': 'RETURNED',
      '-1': 'CANCELLED',
    };
    const status = (account.carrier === 'GHN' ? ghn : ghtk)[code];
    let time =
      account.carrier === 'GHN' ? data['updated_date'] : data['modified'];
    if (
      typeof time === 'string' &&
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(time)
    )
      time = time.replace(' ', 'T') + '+07:00';
    if (
      !status ||
      typeof time !== 'string' ||
      !Number.isFinite(Date.parse(time))
    )
      throw bookingError('TRACKING_EVIDENCE_REQUIRED', 'DEPENDENCY_RESPONSE');
    return {
      trackingNumber,
      status,
      eventCode: code,
      eventTime: new Date(time).toISOString(),
    };
  }
  private account(account: CarrierBookingAccount): {
    base: string;
    headers: Record<string, string>;
  } {
    if (!['GHN', 'GHTK', 'VIETTEL_POST'].includes(account.carrier))
      throw bookingError('UNSUPPORTED_CARRIER', 'VALIDATION');
    const configured =
      CARRIER_DEFAULT_ENDPOINTS[account.carrier]?.[account.environment];
    if (
      !configured ||
      !boundedText(account.apiToken, 500) ||
      /[\r\n]/.test(account.apiToken)
    )
      throw bookingError('INVALID_CARRIER_ACCOUNT', 'VALIDATION');
    let url: URL;
    try {
      url = new URL(account.baseUrl);
    } catch {
      throw bookingError('INVALID_CARRIER_ENDPOINT', 'VALIDATION');
    }
    const allowed = new URL(configured);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.origin !== allowed.origin ||
      url.pathname.replace(/\/+$/, '') !== allowed.pathname.replace(/\/+$/, '')
    )
      throw bookingError('ENVIRONMENT_ENDPOINT_MISMATCH', 'VALIDATION');
    const headers: Record<string, string> = {
      Token: account.apiToken,
      'Content-Type': 'application/json',
    };
    if (account.carrier === 'GHN') {
      if (!account.shopId || !/^[1-9][0-9]{0,9}$/.test(account.shopId))
        throw bookingError('INVALID_GHN_SHOP', 'VALIDATION');
      headers['ShopId'] = account.shopId;
    }
    if (account.partnerCode !== undefined) {
      if (!/^[A-Za-z0-9_-]{1,50}$/.test(account.partnerCode))
        throw bookingError('INVALID_PARTNER_CODE', 'VALIDATION');
      headers['X-Client-Source'] = account.partnerCode;
    }
    return { base: url.href.replace(/\/+$/, ''), headers };
  }
  private async call(
    request: BookingHttpRequest,
    creation = false,
  ): Promise<Record<string, unknown>> {
    const response = await this.http.request(request);
    if (response.status >= 500 || response.status === 408)
      throw bookingError(
        creation ? 'CARRIER_OUTCOME_UNCERTAIN' : 'CARRIER_UNAVAILABLE',
        'DEPENDENCY_UNAVAILABLE',
      );
    if (response.status === 429)
      throw bookingError(
        creation ? 'CARRIER_OUTCOME_UNCERTAIN' : 'CARRIER_RATE_LIMITED',
        'RATE_LIMIT',
      );
    if (response.status < 200 || response.status >= 300)
      throw this.rejected(
        new URL(request.url).host,
        undefined,
        response.status,
        response.data,
      );
    const body = record(response.data);
    if (!body)
      throw bookingError(
        creation ? 'CARRIER_OUTCOME_UNCERTAIN' : 'INVALID_CARRIER_RESPONSE',
        'DEPENDENCY_RESPONSE',
      );
    return body;
  }
  override async create(
    account: CarrierBookingAccount,
    parcel: PackedCarrierParcel,
  ): Promise<CarrierWaybill> {
    const { base, headers } = this.account(account);
    reference(parcel.reference);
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
    if (
      account.carrier === 'GHTK' &&
      parcel.sender.pickupAddressId !== undefined
    ) {
      if (!/^[0-9]{1,50}$/.test(parcel.sender.pickupAddressId))
        throw bookingError('INVALID_ADDRESS_MAPPING', 'VALIDATION');
    } else party(parcel.sender);
    party(parcel.recipient);
    if (
      !Number.isSafeInteger(parcel.weightG) ||
      parcel.weightG <= 0 ||
      parcel.weightG > 50000 ||
      ![parcel.lengthCm, parcel.widthCm, parcel.heightCm].every(
        (v) => Number.isFinite(v) && v > 0 && v <= 200,
      ) ||
      (account.carrier !== 'GHTK' &&
        ![parcel.lengthCm, parcel.widthCm, parcel.heightCm].every(
          Number.isInteger,
        )) ||
      !boundedText(parcel.content, 120)
    )
      throw bookingError('INVALID_PACKED_MEASUREMENTS', 'VALIDATION');
    const cod = amount(parcel.codVnd, 50000000n);
    const declared = amount(
      parcel.declaredValueVnd,
      account.carrier === 'GHTK' ? 19999999n : 5000000n,
    );
    if (
      parcel.deliveryNote !== undefined &&
      !boundedText(parcel.deliveryNote, 500)
    )
      throw bookingError('INVALID_DELIVERY_NOTE', 'VALIDATION');
    let data: unknown;
    let path: string;
    if (account.carrier === 'GHN') {
      if (
        !['2', '5'].includes(parcel.serviceCode) ||
        (parcel.weightG >= 20000 && parcel.serviceCode !== '5')
      )
        throw bookingError('INVALID_SERVICE_MAPPING', 'VALIDATION');
      const to = parcel.recipient,
        from = parcel.sender;
      data = {
        client_order_code: parcel.reference,
        payment_type_id: 1,
        ...(parcel.deliveryNote ? { note: parcel.deliveryNote } : {}),
        required_note: 'KHONGCHOXEMHANG',
        to_name: to.name,
        to_phone: to.phone,
        to_address: to.address,
        to_province_name: to.province,
        // GHN: district must be empty when is_new_to/from_address is true.
        to_district_name: to.newAddress ? '' : to.district,
        to_ward_name: to.ward,
        is_new_to_address: to.newAddress,
        from_name: from.name,
        from_phone: from.phone,
        from_address: from.address,
        from_province_name: from.province,
        from_district_name: from.newAddress ? '' : from.district,
        from_ward_name: from.ward,
        is_new_from_address: from.newAddress,
        service_type_id: Number(parcel.serviceCode),
        weight: parcel.weightG,
        length: parcel.lengthCm,
        width: parcel.widthCm,
        height: parcel.heightCm,
        cod_amount: cod,
        insurance_value: declared,
        content: parcel.content,
        items: [
          {
            name: parcel.content,
            quantity: 1,
            weight: parcel.weightG,
            length: parcel.lengthCm,
            width: parcel.widthCm,
            height: parcel.heightCm,
          },
        ],
      };
      path = '/v2/shipping-order/create';
    } else if (account.carrier === 'GHTK') {
      if (!['road', 'fly'].includes(parcel.serviceCode))
        throw bookingError('INVALID_SERVICE_MAPPING', 'VALIDATION');
      // GHTK Express refuses a zero value (seen on GHTK sandbox, 2026-11-29), so an order without
      // a declared value is sent as 1 VND. Only the carrier payload changes, never the stored order.
      const goodsValue = declared || 1;
      // Refuse before the HTTP call so dispatch fails over to the next candidate carrier.
      if (cod + goodsValue >= GHTK_EXPRESS_VALUE_LIMIT_VND)
        throw bookingError('CARRIER_VALUE_LIMIT_EXCEEDED');
      const from = parcel.sender,
        to = parcel.recipient;
      // GHTK documents products.weight in KG; send kilograms explicitly (exact: gram / 1000).
      const weightKg = parcel.weightG / 1000;
      data = {
        products: [
          {
            name: parcel.content,
            weight: weightKg,
            quantity: 1,
            length: parcel.lengthCm,
            width: parcel.widthCm,
            height: parcel.heightCm,
          },
        ],
        order: {
          id: parcel.reference,
          ...(from.pickupAddressId
            ? {
                pick_address_id: from.pickupAddressId,
                ...(from.name ? { pick_name: from.name } : {}),
                ...(from.phone ? { pick_tel: from.phone } : {}),
                ...(from.address ? { pick_address: from.address } : {}),
                ...(from.province ? { pick_province: from.province } : {}),
                ...(from.ward ? { pick_ward: from.ward } : {}),
              }
            : {
                pick_name: from.name,
                pick_tel: from.phone,
                pick_address: from.address,
                pick_province: from.province,
                ...(from.newAddress ? {} : { pick_district: from.district }),
                pick_ward: from.ward,
              }),
          name: to.name,
          tel: to.phone,
          address: to.address,
          province: to.province,
          // Two-level (new) addresses have no district; GHTK's fee/order APIs take province + ward only.
          ...(to.newAddress ? {} : { district: to.district }),
          ward: to.ward,
          hamlet: 'Khác',
          is_freeship: 1,
          ...(parcel.deliveryNote ? { note: parcel.deliveryNote } : {}),
          pick_money: cod,
          value: goodsValue,
          transport: parcel.serviceCode,
          weight_option: 'kilogram',
          total_weight: weightKg,
        },
      };
      path = '/services/shipment/order';
    } else {
      if (!/^[A-Za-z0-9_-]{1,20}$/.test(parcel.serviceCode))
        throw bookingError('INVALID_SERVICE_MAPPING', 'VALIDATION');
      const from = parcel.sender;
      const to = parcel.recipient;
      const addressText = (value: CarrierParty): string =>
        [value.address, value.ward, value.district, value.province]
          .filter((part): part is string => Boolean(part?.trim()))
          .join(', ');
      const senderAddress = addressText(from);
      const receiverAddress = addressText(to);
      if (
        Buffer.byteLength(senderAddress, 'utf8') > 150 ||
        Buffer.byteLength(receiverAddress, 'utf8') > 150 ||
        !boundedText(senderAddress, 150) ||
        !boundedText(receiverAddress, 150)
      )
        throw bookingError('INVALID_ADDRESS_MAPPING', 'VALIDATION');
      const vtpNote = parcel.deliveryNote ?? '';
      if (Buffer.byteLength(vtpNote, 'utf8') > 150)
        throw bookingError('INVALID_DELIVERY_NOTE', 'VALIDATION');
      data = {
        ORDER_NUMBER: parcel.reference,
        SENDER_FULLNAME: from.name,
        SENDER_ADDRESS: senderAddress,
        SENDER_PHONE: from.phone,
        RECEIVER_FULLNAME: to.name,
        RECEIVER_ADDRESS: receiverAddress,
        RECEIVER_PHONE: to.phone,
        PRODUCT_NAME: parcel.content,
        PRODUCT_QUANTITY: 1,
        PRODUCT_PRICE: declared,
        PRODUCT_WEIGHT: parcel.weightG,
        PRODUCT_LENGTH: parcel.lengthCm,
        PRODUCT_WIDTH: parcel.widthCm,
        PRODUCT_HEIGHT: parcel.heightCm,
        ORDER_PAYMENT: 1,
        ORDER_SERVICE: parcel.serviceCode,
        ORDER_SERVICE_ADD: '',
        PRODUCT_TYPE: 'HH',
        ORDER_NOTE: vtpNote,
        MONEY_COLLECTION: cod,
        EXTRA_MONEY: 0,
        CHECK_UNIQUE: true,
        PRODUCT_DETAIL: [
          {
            PRODUCT_NAME: parcel.content,
            PRODUCT_QUANTITY: 1,
            PRODUCT_PRICE: declared,
          },
        ],
        ENABLE_SORT_CODE: false,
      };
      path = '/v2/order/createOrderNlp';
    }
    const body = await this.call(
      {
        method: 'POST',
        url: base + path,
        headers,
        data,
        ...(account.carrier === 'GHTK'
          ? { timeoutMs: GHTK_CREATE_TIMEOUT_MS }
          : {}),
      },
      true,
    );
    if (account.carrier === 'VIETTEL_POST') {
      if (body['status'] !== 200 || body['error'] !== false) {
        if (body['error'] === true && body['status'] === 200)
          throw this.rejected(account.carrier, parcel.reference, 200, body);
        throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
      }
      const result = record(body['data']);
      return this.waybill(result?.['ORDER_NUMBER'], parcel.reference, true);
    }
    if (account.carrier === 'GHN') {
      if (typeof body['code'] !== 'number' || body['code'] >= 500)
        throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
      if (body['code'] !== 200)
        throw this.rejected(account.carrier, parcel.reference, 200, body);
      const result = record(body['data']);
      return {
        ...this.waybill(result?.['order_code'], parcel.reference, true),
        ...(this.keepsPrebookFee(account)
          ? {}
          : this.bookingFee([result?.['total_fee']])),
      };
    }
    if (typeof body['success'] !== 'boolean')
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
    const duplicate = record(body['error']);
    if (body['success'] === false && duplicate?.['code'] === 'ORDER_ID_EXIST')
      throw bookingError('CARRIER_REFERENCE_EXISTS', 'CONFLICT');
    if (body['success'] !== true)
      throw this.rejected(account.carrier, parcel.reference, 200, body);
    const result = record(body['order']);
    if (result?.['partner_id'] !== parcel.reference)
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_RESPONSE');
    // GHTK Create Order returns shipping (`fee`) and declared-value (`insurance_fee`) separately.
    return {
      ...this.waybill(result['label'], parcel.reference, true),
      ...(this.keepsPrebookFee(account)
        ? {}
        : this.bookingFee([result['fee'], result['insurance_fee'] ?? 0])),
    };
  }
  /**
   * Sums the fee components a carrier reported. Any malformed component drops the whole fee, so a
   * partial amount is never billed; dispatch then bills the frozen prebooking quote.
   */
  private bookingFee(components: readonly unknown[]): {
    chargedFeeVnd?: string;
  } {
    let total = 0n;
    for (const value of components) {
      const amount =
        typeof value === 'number' && Number.isSafeInteger(value)
          ? String(value)
          : value;
      if (typeof amount !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(amount))
        return {};
      total += BigInt(amount);
    }
    return total > 0n ? { chargedFeeVnd: total.toString() } : {};
  }
  /**
   * A SANDBOX account priced by a production quote API (GHN_QUOTE_* / GHTK_QUOTE_*) must not be
   * re-billed with the sandbox waybill fee, so none is reported and the prebooking quote stays billed.
   */
  private keepsPrebookFee(account: CarrierBookingAccount): boolean {
    return (
      (account.carrier === 'GHN' || account.carrier === 'GHTK') &&
      account.environment === 'SANDBOX' &&
      ['BASE_URL', 'TOKEN'].some((key) =>
        this.config.get<string>(`${account.carrier}_QUOTE_${key}`)?.trim(),
      )
    );
  }
  /** GHTK order status: `ship_money` + `insurance` + every `ext_fees[].amount` surcharge. */
  private ghtkLookupFee(result: Record<string, unknown>): unknown[] {
    const extFees = result['ext_fees'] ?? [];
    if (!Array.isArray(extFees)) return [undefined];
    return [
      result['ship_money'],
      result['insurance'] ?? 0,
      ...extFees.map((fee) => record(fee)?.['amount']),
    ];
  }
  private waybill(
    value: unknown,
    ref: string,
    creation = false,
  ): CarrierWaybill {
    if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(value))
      throw bookingError(
        creation ? 'CARRIER_OUTCOME_UNCERTAIN' : 'INVALID_CARRIER_RESPONSE',
        'DEPENDENCY_RESPONSE',
      );
    return { trackingNumber: value, reference: ref };
  }
  override async lookup(
    account: CarrierBookingAccount,
    ref: string,
  ): Promise<CarrierWaybill> {
    const { base, headers } = this.account(account);
    reference(ref);
    // The published VTP contract has no lookup-by-partner-reference endpoint.
    // Keep the create outcome unresolved instead of guessing absence and duplicating a waybill.
    if (account.carrier === 'VIETTEL_POST')
      throw bookingError('LOOKUP_UNRESOLVED', 'DEPENDENCY_RESPONSE');
    const body = await this.call(
      account.carrier === 'GHN'
        ? {
            method: 'GET',
            url: base + '/v2/shipping-order/detail-by-client-code',
            headers,
            params: { client_order_code: ref },
          }
        : {
            method: 'GET',
            // GHTK resolves a partner reference only with the "partner_id:" prefix; a bare value is read as a label.
            url:
              base +
              '/services/shipment/v2/partner_id:' +
              encodeURIComponent(ref),
            headers,
          },
    );
    const result = record(body[account.carrier === 'GHN' ? 'data' : 'order']);
    const ok =
      account.carrier === 'GHN'
        ? body['code'] === 200
        : body['success'] === true;
    if (!ok || !result)
      throw bookingError('LOOKUP_UNRESOLVED', 'DEPENDENCY_RESPONSE');
    if (
      result[account.carrier === 'GHN' ? 'client_order_code' : 'partner_id'] !==
      ref
    )
      throw bookingError('LOOKUP_REFERENCE_MISMATCH', 'DEPENDENCY_RESPONSE');
    return {
      ...this.waybill(
        result[account.carrier === 'GHN' ? 'order_code' : 'label_id'],
        ref,
      ),
      ...(this.keepsPrebookFee(account)
        ? {}
        : this.bookingFee(
            account.carrier === 'GHN'
              ? [result['total_fee']]
              : this.ghtkLookupFee(result),
          )),
    };
  }
  override async cancel(
    account: CarrierBookingAccount,
    tracking: string,
  ): Promise<void> {
    const { base, headers } = this.account(account);
    this.waybill(tracking, '');
    if (account.carrier === 'VIETTEL_POST') {
      const body = await this.call({
        method: 'POST',
        url: base + '/v2/order/UpdateOrder',
        headers,
        data: { TYPE: 4, ORDER_NUMBER: tracking },
      });
      if (body['status'] !== 200 || body['error'] !== false)
        throw bookingError('CANCELLATION_UNCONFIRMED', 'DEPENDENCY_RESPONSE');
      return;
    }
    const body = await this.call(
      account.carrier === 'GHN'
        ? {
            method: 'POST',
            url: base + '/v2/switch-status/cancel',
            headers,
            data: {
              order_codes: [tracking],
              reason_code: 'GHN-CANCEL-OTHER',
              reason: 'ORCA cancellation request',
            },
          }
        : {
            method: 'POST',
            url:
              base +
              '/services/shipment/cancel/' +
              encodeURIComponent(tracking),
            headers,
          },
    );
    const cancelled =
      account.carrier === 'GHN'
        ? body['code'] === 200 &&
          Array.isArray(body['data']) &&
          body['data'].some((v) => {
            const r = record(v);
            return r?.['order_code'] === tracking && r['result'] === true;
          })
        : body['success'] === true;
    if (!cancelled)
      throw bookingError('CANCELLATION_UNCONFIRMED', 'DEPENDENCY_RESPONSE');
  }
}
