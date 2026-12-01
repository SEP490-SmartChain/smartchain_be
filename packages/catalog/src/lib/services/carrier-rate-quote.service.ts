import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CarrierAccountStatus, DeploymentEnvironment } from '@prisma/client';

import {
  PrismaService,
  type OrcaPlatformRlsContext,
  type OrcaSystemRlsContext,
} from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import { CredentialCrypto } from '../adapters/credential-crypto';
import { CARRIER_DEFAULT_ENDPOINTS } from '../config/carrier-endpoint.config';
import { CarrierPingHttpClient } from '../ports/carrier-ping-http.client';
import type {
  SellerGeoNode,
  SellerQuotePreviewOutcome,
  SellerQuoteScenario,
} from '../seller-freight/shared';

export interface CarrierQuoteScenario {
  readonly serviceId: string;
  readonly originDivisionCode: string;
  readonly destinationDivisionCode: string;
  readonly weightG: number;
  readonly lengthCm: number;
  readonly widthCm: number;
  readonly heightCm: number;
  readonly declaredValueVnd: number;
  readonly codValueVnd: number;
  /**
   * GHTK only: price from the account's registered pickup point (default). Reverse parcels picked up
   * at the customer's address pass false so the origin ward is used instead.
   */
  readonly useAccountPickup?: boolean;
}

export interface CarrierQuoteResult {
  readonly quotedPriceVnd: number | null;
  readonly deliveryDays: number | null;
  readonly isDeliverable: boolean;
  readonly feeBreakdown: Readonly<Record<string, number | string | boolean>>;
}

interface GeoNode {
  code: string;
  type: 'PROVINCE' | 'DISTRICT' | 'WARD';
  name: string;
  parent: GeoNode | null;
  locationMappings: { carrierLocationCode: string }[];
}

interface GhnPreviewResponse {
  code?: unknown;
  message?: unknown;
  data?: {
    total_fee?: unknown;
    expected_delivery_time?: unknown;
    fee?: {
      main_service?: unknown;
      insurance?: unknown;
      cod_fee?: unknown;
      station_do?: unknown;
      station_pu?: unknown;
      return?: unknown;
    } | null;
  } | null;
}

// Preview Order only prices a parcel; no order is created, so the contact fields are fixed placeholders.
const GHN_QUOTE_CONTACT = {
  name: 'ORCA rate quote',
  phone: '0900000000',
  content: 'ORCA rate quote sample',
} as const;

interface GhtkFeeResponse {
  success?: unknown;
  fee?: {
    fee?: unknown;
    insurance_fee?: unknown;
    extFees?: unknown;
  } | null;
}

/** GHN's answer when it does not know the receiver ward of a new two-level address. */
const GHN_UNKNOWN_WARD = /phường\/xã người nhận không tồn tại/iu;

function quoteError(code: string): Error {
  return new Error(`RATE_QUOTE.${code}`);
}

/** A carrier 5xx/429 is a temporary outage, not a refusal: the caller may retry the quote. */
function assertQuoteAvailable(status: number): void {
  if (status >= 500 || status === 429)
    throw new ApplicationError({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'CARRIER.TEMPORARILY_UNAVAILABLE',
      message: `Carrier fee quote is temporarily unavailable (HTTP ${status}).`,
      messageKey: 'common.dependencyUnavailable',
      retryable: true,
    });
}

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

/** ORCA addresses are two-level (ward → province); a district between them is tolerated for legacy data. */
function provinceOf(ward: GeoNode): GeoNode | null {
  const parent = ward.parent;
  if (!parent) return null;
  if (parent.type === 'PROVINCE') return parent;
  return parent.parent?.type === 'PROVINCE' ? parent.parent : null;
}

/** GHN's canonical province names omit the administrative prefix ("Hồ Chí Minh", not "Thành phố Hồ Chí Minh"). */
function ghnProvinceName(name: string): string {
  return name.replace(/^(Thành phố|Tỉnh)\s+/u, '').trim();
}

@Injectable()
export class CarrierRateQuoteService {
  private readonly logger = new Logger(CarrierRateQuoteService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly db: PrismaService,
    private readonly crypto: CredentialCrypto,
    private readonly endpoints: CarrierEndpointResolver,
    private readonly http: CarrierPingHttpClient,
  ) {}

  async quote(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    carrierAccountId: string,
    scenario: CarrierQuoteScenario,
  ): Promise<CarrierQuoteResult> {
    // The packed dispatch job is authorized for carrier accounts only through its shipment
    // scope (orca_dispatch_scope); carrier.read is the platform/collection read action.
    const isDispatchJob =
      context.actorScope === 'SYSTEM' &&
      context.systemJob === 'dispatch_booking' &&
      Boolean(context.jobId) &&
      Boolean(context.tenantId);
    const readAction = isDispatchJob ? 'shipment.read' : 'carrier.read';
    const account = await this.db.withOrcaContext(
      { ...context, action: readAction },
      (tx) =>
        tx.carrierAccount.findFirst({
          where: {
            id: carrierAccountId,
            status: CarrierAccountStatus.CONNECTED,
          },
          select: {
            id: true,
            carrierId: true,
            environment: true,
            encryptedCredentials: true,
            pickupMapping: true,
            orcaCarrier: { select: { code: true } },
          },
        }),
    );
    if (
      !account ||
      (account.environment !== DeploymentEnvironment.SANDBOX && !isDispatchJob)
    )
      throw quoteError('SANDBOX_ACCOUNT_REQUIRED');
    const [origin, destination, service] = await this.db.withOrcaContext(
      { ...context, action: readAction },
      async (tx) =>
        Promise.all([
          tx.adminDivision.findUnique({
            where: { code: scenario.originDivisionCode },
            include: {
              parent: {
                include: {
                  parent: true,
                  locationMappings: { where: { carrierId: account.carrierId } },
                },
              },
              locationMappings: { where: { carrierId: account.carrierId } },
            },
          }),
          tx.adminDivision.findUnique({
            where: { code: scenario.destinationDivisionCode },
            include: {
              parent: {
                include: {
                  parent: true,
                  locationMappings: { where: { carrierId: account.carrierId } },
                },
              },
              locationMappings: { where: { carrierId: account.carrierId } },
            },
          }),
          tx.carrierService.findFirst({
            where: {
              id: scenario.serviceId,
              carrierId: account.carrierId,
              isActive: true,
              deletedAt: null,
            },
            select: { code: true },
          }),
        ]),
    );
    if (!origin || !destination || !service)
      throw quoteError('SCENARIO_REFERENCE_INVALID');
    const originGeo = origin as unknown as GeoNode;
    const destinationGeo = destination as unknown as GeoNode;
    if (
      originGeo.type !== 'WARD' ||
      destinationGeo.type !== 'WARD' ||
      !provinceOf(originGeo) ||
      !provinceOf(destinationGeo)
    )
      throw quoteError('WARD_DIVISION_REQUIRED');

    const transport =
      this.config.get<string>('DISPATCH_CARRIER_TRANSPORT') ?? 'CARRIER';
    if (transport === 'MOCK3PL') {
      if (account.environment !== DeploymentEnvironment.SANDBOX)
        throw quoteError('SIMULATOR_FORBIDDEN_IN_PRODUCTION');
      return this.quoteSimulator(
        account.orcaCarrier.code,
        scenario,
        originGeo,
        destinationGeo,
      );
    }
    if (transport !== 'CARRIER') throw quoteError('INVALID_TRANSPORT');
    const credentials = this.crypto.decrypt(account.encryptedCredentials);
    const baseUrl = await this.endpoints.resolveBaseUrl(
      account.orcaCarrier.code,
      account.environment,
    );
    if (account.orcaCarrier.code === 'GHN')
      return this.quoteGhn(
        baseUrl,
        credentials,
        service.code,
        scenario,
        originGeo,
        destinationGeo,
        account.environment,
      );
    if (account.orcaCarrier.code === 'GHTK') {
      const zoneEtaDays = await this.carrierZoneEtaDays(
        context,
        readAction,
        account.carrierId,
        provinceOf(originGeo)?.code ?? null,
        provinceOf(destinationGeo)?.code ?? null,
      );
      return this.quoteGhtk(
        baseUrl,
        credentials,
        service.code,
        scenario,
        scenario.useAccountPickup === false ? null : account.pickupMapping,
        originGeo,
        destinationGeo,
        zoneEtaDays,
        account.environment,
      );
    }
    throw quoteError('CARRIER_NOT_SUPPORTED');
  }

  /** Remote simulator integration; production accounts never enter this path. */
  private async quoteSimulator(
    carrier: string,
    scenario: CarrierQuoteScenario,
    origin: GeoNode,
    destination: GeoNode,
  ): Promise<CarrierQuoteResult> {
    const raw = this.config.get<string>('DISPATCH_MOCK3PL_URL') ?? '';
    const token = this.config.get<string>('DISPATCH_MOCK3PL_TOKEN') ?? '';
    const scenarioId =
      this.config.get<string>('DISPATCH_MOCK3PL_SCENARIO') ?? '';
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw quoteError('SIMULATOR_NOT_CONFIGURED');
    }
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !token ||
      /[\r\n]/.test(token) ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(scenarioId) ||
      !['GHN', 'GHTK', 'VIETTEL_POST'].includes(carrier)
    )
      throw quoteError('SIMULATOR_NOT_CONFIGURED');
    const response = await this.http.request({
      method: 'POST',
      url: `${url.href.replace(/\/+$/, '')}/v1/carriers/${carrier}/quote`,
      headers: { 'x-mock-token': token, 'Content-Type': 'application/json' },
      timeoutMs: 8000,
      data: {
        scenarioId,
        weightGram: scenario.weightG,
        lengthCm: scenario.lengthCm.toFixed(2),
        widthCm: scenario.widthCm.toFixed(2),
        heightCm: scenario.heightCm.toFixed(2),
        codVnd: String(scenario.codValueVnd),
        originProvince: provinceOf(origin)?.name,
        destinationProvince: provinceOf(destination)?.name,
      },
    });
    assertQuoteAvailable(response.status);
    const body: unknown = response.data;
    if (
      response.status !== 200 ||
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body)
    )
      throw quoteError('SIMULATOR_QUOTE_INVALID_RESPONSE');
    const data = body as Record<string, unknown>;
    const fee = data['chargedFeeVnd'];
    const days = data['deliveryDays'];
    if (
      typeof fee !== 'string' ||
      !/^[1-9]\d{0,14}$/.test(fee) ||
      !Number.isSafeInteger(Number(fee)) ||
      typeof days !== 'number' ||
      !Number.isSafeInteger(days) ||
      days < 0 ||
      days > 365
    )
      throw quoteError('SIMULATOR_QUOTE_INVALID_RESPONSE');
    return {
      quotedPriceVnd: Number(fee),
      deliveryDays: days,
      isDeliverable: true,
      feeBreakdown: { total: fee, source: 'SIMULATOR' },
    };
  }

  private async quoteGhn(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    serviceCode: string,
    scenario: CarrierQuoteScenario,
    origin: GeoNode,
    destination: GeoNode,
    environment: DeploymentEnvironment,
  ): Promise<CarrierQuoteResult> {
    const override = this.ghnQuoteOverride(environment);
    const shopId =
      override?.shopId ?? String(credentials['shopId'] ?? '').trim();
    const token =
      override?.token ?? String(credentials['apiToken'] ?? '').trim();
    const serviceTypeId = Number(serviceCode);
    const fromProvince = provinceOf(origin);
    const toProvince = provinceOf(destination);
    if (
      !token ||
      !/^\d{1,12}$/.test(shopId) ||
      ![2, 5].includes(serviceTypeId) ||
      !fromProvince ||
      !toProvince ||
      !origin.name ||
      !destination.name
    )
      throw quoteError('GHN_MAPPING_OR_CREDENTIAL_INVALID');
    const headers = {
      Token: token,
      ShopId: shopId,
      'Content-Type': 'application/json',
    };
    // Preview Order accepts the new two-level address (ward + province, district left empty) and
    // returns both the fee and the expected delivery time; it does not create an order.
    const request = {
      payment_type_id: 1,
      required_note: 'KHONGCHOXEMHANG',
      from_name: GHN_QUOTE_CONTACT.name,
      from_phone: GHN_QUOTE_CONTACT.phone,
      from_address: `${origin.name}, ${ghnProvinceName(fromProvince.name)}`,
      from_ward_name: origin.name,
      from_district_name: '',
      from_province_name: ghnProvinceName(fromProvince.name),
      is_new_from_address: true,
      to_name: GHN_QUOTE_CONTACT.name,
      to_phone: GHN_QUOTE_CONTACT.phone,
      to_address: `${destination.name}, ${ghnProvinceName(toProvince.name)}`,
      to_ward_name: destination.name,
      to_district_name: '',
      to_province_name: ghnProvinceName(toProvince.name),
      is_new_to_address: true,
      service_type_id: serviceTypeId,
      weight: scenario.weightG,
      length: scenario.lengthCm,
      width: scenario.widthCm,
      height: scenario.heightCm,
      insurance_value: scenario.declaredValueVnd,
      cod_amount: scenario.codValueVnd,
      content: GHN_QUOTE_CONTACT.content,
      items: [
        {
          name: GHN_QUOTE_CONTACT.content,
          quantity: 1,
          weight: scenario.weightG,
          length: scenario.lengthCm,
          width: scenario.widthCm,
          height: scenario.heightCm,
        },
      ],
    };
    const response = await this.http.request({
      method: 'POST',
      url: `${override?.baseUrl ?? baseUrl}/v2/shipping-order/preview`,
      headers,
      data: request,
      timeoutMs: 8000,
    });
    assertQuoteAvailable(response.status);
    const body = response.data as GhnPreviewResponse | null;
    if (response.status !== 200 || body?.code !== 200 || !body.data) {
      // GHN's two-level address list still misses some 2025 wards; the planner then samples
      // another ward of the province instead of repeating a route GHN cannot price.
      if (GHN_UNKNOWN_WARD.test(String(body?.message ?? '')))
        throw quoteError('GHN_WARD_NOT_FOUND');
      this.logger.warn(
        `GHN preview rejected: http=${response.status} body=${JSON.stringify(response.data).slice(0, 400)}`,
      );
      throw quoteError('GHN_QUOTE_REJECTED');
    }
    const total = amount(body.data.total_fee);
    if (total === null) throw quoteError('GHN_QUOTE_INVALID_RESPONSE');
    const etaMs =
      typeof body.data.expected_delivery_time === 'string'
        ? Date.parse(body.data.expected_delivery_time)
        : Number.NaN;
    const deliveryDays = Number.isFinite(etaMs)
      ? Math.max(0, (etaMs - Date.now()) / 86_400_000)
      : null;
    const fee = body.data.fee;
    return {
      quotedPriceVnd: total,
      deliveryDays,
      isDeliverable: true,
      feeBreakdown: {
        total,
        ...(Number.isFinite(etaMs)
          ? { expectedDeliveryAt: new Date(etaMs).toISOString() }
          : {}),
        service: amount(fee?.main_service) ?? 0,
        insurance: amount(fee?.insurance) ?? 0,
        cod: amount(fee?.cod_fee) ?? 0,
        pickupStation: amount(fee?.station_pu) ?? 0,
        deliveryStation: amount(fee?.station_do) ?? 0,
        return: amount(fee?.return) ?? 0,
        ...(override ? { priceSource: 'GHN_PRODUCTION_API' } : {}),
      },
    };
  }

  /**
   * GHTK's fee API returns only the price, and its delivery lookups are not public. The estimate is
   * therefore the route's `carrier_zones.eta_days` (GHTK's published schedule), passed in by the caller.
   */
  private async quoteGhtk(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    serviceCode: string,
    scenario: CarrierQuoteScenario,
    pickupValue: unknown,
    origin: GeoNode,
    destination: GeoNode,
    zoneEtaDays: number | null,
    environment: DeploymentEnvironment,
  ): Promise<CarrierQuoteResult> {
    const override = this.ghtkQuoteOverride(environment);
    const pickup =
      pickupValue &&
      typeof pickupValue === 'object' &&
      !Array.isArray(pickupValue)
        ? (pickupValue as Record<string, unknown>)
        : {};
    const token =
      override?.token ?? String(credentials['apiToken'] ?? '').trim();
    const province = provinceOf(destination)?.name;
    if (!token || !province || !destination.name)
      throw quoteError('GHTK_MAPPING_OR_CREDENTIAL_INVALID');
    if (!['road', 'fly'].includes(serviceCode.toLowerCase()))
      throw quoteError('GHTK_SERVICE_CODE_UNSUPPORTED');
    const params: Record<string, string | number> = {
      province,
      ward: destination.name,
      weight: scenario.weightG,
      value: scenario.declaredValueVnd,
      transport: serviceCode.toLowerCase(),
    };
    // The pickup names come from the account mapping when set, otherwise from the scenario's origin
    // ward; pick_address_id is sent as well because GHTK falls back to the names when it is not valid.
    const mapped = (key: string): string | null => {
      const value = pickup[key];
      return typeof value === 'string' && value.trim() ? value.trim() : null;
    };
    const pickProvince =
      mapped('pick_province') ?? provinceOf(origin)?.name ?? null;
    const pickWard = mapped('pick_ward') ?? origin.name ?? null;
    if (!pickProvince || !pickWard)
      throw quoteError('GHTK_PICKUP_MAPPING_REQUIRED');
    params['pick_province'] = pickProvince;
    params['pick_ward'] = pickWard;
    // A pickup ID belongs to the GHTK account that registered it, so a sandbox ID is not sent to
    // the production quote account; the pickup names above identify the origin instead.
    const pickAddressId = override ? null : mapped('pick_address_id');
    if (pickAddressId) params['pick_address_id'] = pickAddressId;
    // The district is optional in GHTK's fee API and absent from two-level addresses.
    const pickDistrict = mapped('pick_district');
    if (pickDistrict) params['pick_district'] = pickDistrict;
    const partner = override
      ? override.partnerCode
      : String(credentials['partnerCode'] ?? '').trim();
    const response = await this.http.request({
      method: 'GET',
      url: `${override?.baseUrl ?? baseUrl}/services/shipment/fee`,
      headers: {
        Token: token,
        ...(partner ? { 'X-Client-Source': partner } : {}),
      },
      params,
      timeoutMs: 12000,
    });
    assertQuoteAvailable(response.status);
    const body = response.data as GhtkFeeResponse | null;
    if (response.status !== 200 || body?.success !== true || !body.fee) {
      this.logger.warn(
        `GHTK fee rejected: http=${response.status} body=${JSON.stringify(response.data).slice(0, 400)}`,
      );
      throw quoteError('GHTK_QUOTE_REJECTED');
    }
    // GHTK /services/shipment/fee defines fee.fee as the total, including insurance/ext fees.
    // https://pro-docs.ghtk.vn/3-shipping_api/#32-calculate-shipping-fee-api
    const fee = amount(body.fee.fee);
    // GHTK retired fee.delivery: the fee API now only returns an estimate, and whether the address is
    // serviceable is decided when the order is created (the booking step must handle that rejection).
    if (fee === null) {
      this.logger.warn(
        `GHTK fee missing: body=${JSON.stringify(response.data).slice(0, 400)}`,
      );
      throw quoteError('GHTK_QUOTE_REJECTED');
    }
    const extraFees = Array.isArray(body.fee.extFees)
      ? body.fee.extFees.length
      : 0;
    return {
      quotedPriceVnd: fee,
      deliveryDays: zoneEtaDays,
      isDeliverable: true,
      feeBreakdown: {
        fee,
        insurance: amount(body.fee.insurance_fee) ?? 0,
        extraFeeCount: extraFees,
        ...(override ? { priceSource: 'GHTK_PRODUCTION_API' } : {}),
      },
    };
  }

  /**
   * Opt-in exception to environment separation: SANDBOX accounts may be priced with production
   * quote credentials. Only the price-only calls (GHTK fee, GHN Preview Order) use them; booking,
   * cancellation and tracking never send them. A half or wrong configuration fails instead of
   * mixing price sources.
   */
  private ghnQuoteOverride(
    environment: DeploymentEnvironment,
  ): { baseUrl: string; token: string; shopId: string } | null {
    if (environment !== DeploymentEnvironment.SANDBOX) return null;
    const read = (key: string): string =>
      this.config.get<string>(key)?.trim() ?? '';
    const baseUrl = read('GHN_QUOTE_BASE_URL').replace(/\/+$/, '');
    const token = read('GHN_QUOTE_TOKEN');
    const shopId = read('GHN_QUOTE_SHOP_ID');
    if (!baseUrl && !token && !shopId) return null;
    if (
      baseUrl !==
        CARRIER_DEFAULT_ENDPOINTS['GHN']?.[DeploymentEnvironment.PRODUCTION] ||
      !token ||
      /[\r\n]/.test(token) ||
      !/^\d{1,12}$/.test(shopId)
    )
      throw quoteError('GHN_QUOTE_OVERRIDE_INVALID');
    return { baseUrl, token, shopId };
  }

  private ghtkQuoteOverride(
    environment: DeploymentEnvironment,
  ): { baseUrl: string; token: string; partnerCode: string } | null {
    if (environment !== DeploymentEnvironment.SANDBOX) return null;
    const read = (key: string): string =>
      this.config.get<string>(key)?.trim() ?? '';
    const baseUrl = read('GHTK_QUOTE_BASE_URL').replace(/\/+$/, '');
    const token = read('GHTK_QUOTE_TOKEN');
    if (!baseUrl && !token) return null;
    if (
      baseUrl !==
        CARRIER_DEFAULT_ENDPOINTS['GHTK']?.[DeploymentEnvironment.PRODUCTION] ||
      !token ||
      /[\r\n]/.test(token)
    )
      throw quoteError('GHTK_QUOTE_OVERRIDE_INVALID');
    return { baseUrl, token, partnerCode: read('GHTK_QUOTE_PARTNER_CODE') };
  }

  /** Route estimate from the platform's carrier_zones table; null when the route has no row. */
  private async carrierZoneEtaDays(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    action: 'shipment.read' | 'carrier.read',
    carrierId: string,
    fromProvince: string | null,
    toProvince: string | null,
  ): Promise<number | null> {
    if (!fromProvince || !toProvince) return null;
    const row = await this.db.withOrcaContext({ ...context, action }, (tx) =>
      tx.carrierZone.findUnique({
        where: {
          carrierId_fromProvince_toProvince: {
            carrierId,
            fromProvince,
            toProvince,
          },
        },
        select: { etaDays: true },
      }),
    );
    return row?.etaDays ?? null;
  }

  /**
   * Quote-only preview on pre-authorized SQL material for an active Seller Owner D2 warehouse.
   * Performs zero database reads/writes and never leaks decrypted credentials or raw PII.
   */
  async quoteAuthorizedSellerMaterial(
    scenario: SellerQuoteScenario,
  ): Promise<SellerQuotePreviewOutcome> {
    const toGeoNode = (node: SellerGeoNode): GeoNode => ({
      code: node.code,
      type: node.type,
      name: node.name,
      parent: node.parent ? toGeoNode(node.parent) : null,
      locationMappings: Array.isArray(node.locationMappings)
        ? [...node.locationMappings]
        : [],
    });

    const originGeo = toGeoNode(scenario.originGeo);
    const destinationGeo = toGeoNode(scenario.destinationGeo);
    if (
      originGeo.type !== 'WARD' ||
      destinationGeo.type !== 'WARD' ||
      !provinceOf(originGeo) ||
      !provinceOf(destinationGeo)
    ) {
      return { kind: 'FAILED', reason: 'ADDRESS_UNMAPPED' };
    }

    const carrierScenario: CarrierQuoteScenario = {
      serviceId: scenario.serviceId,
      originDivisionCode: originGeo.code,
      destinationDivisionCode: destinationGeo.code,
      weightG: scenario.weightG,
      lengthCm: scenario.lengthCm,
      widthCm: scenario.widthCm,
      heightCm: scenario.heightCm,
      declaredValueVnd: scenario.declaredValueVnd,
      codValueVnd: scenario.codValueVnd,
      useAccountPickup: true,
    };

    try {
      const transport =
        this.config.get<string>('DISPATCH_CARRIER_TRANSPORT') ?? 'CARRIER';
      let quoteResult: CarrierQuoteResult;

      if (transport === 'MOCK3PL') {
        if (
          scenario.carrierAccount.environment !== DeploymentEnvironment.SANDBOX
        ) {
          return { kind: 'FAILED', reason: 'NO_QUOTE' };
        }
        quoteResult = await this.quoteSimulator(
          scenario.carrierAccount.carrierCode,
          carrierScenario,
          originGeo,
          destinationGeo,
        );
      } else if (transport === 'CARRIER') {
        const expectedKeyVersion = this.config.get<string>(
          'CREDENTIAL_ENCRYPTION_KEY_VERSION',
        );
        if (
          expectedKeyVersion &&
          scenario.carrierAccount.keyVersion !== expectedKeyVersion
        ) {
          return { kind: 'FAILED', reason: 'NO_QUOTE' };
        }
        const credentials = this.crypto.decrypt(
          scenario.carrierAccount.encryptedCredentials,
        );
        const baseUrl =
          scenario.resolvedBaseUrl ??
          (await this.endpoints.resolveBaseUrl(
            scenario.carrierAccount.carrierCode,
            scenario.carrierAccount.environment,
          ));

        if (scenario.carrierAccount.carrierCode === 'GHN') {
          const pickup = scenario.carrierAccount.pickupMapping;
          if (
            pickup &&
            typeof pickup === 'object' &&
            !Array.isArray(pickup) &&
            typeof (pickup as Record<string, unknown>)['shop_id'] ===
              'string' &&
            (pickup as Record<string, unknown>)['shop_id'] !==
              credentials['shopId']
          ) {
            return { kind: 'FAILED', reason: 'NO_QUOTE' };
          }
          quoteResult = await this.quoteGhn(
            baseUrl,
            credentials,
            scenario.serviceCode,
            carrierScenario,
            originGeo,
            destinationGeo,
            scenario.carrierAccount.environment,
          );
        } else if (scenario.carrierAccount.carrierCode === 'GHTK') {
          quoteResult = await this.quoteGhtk(
            baseUrl,
            credentials,
            scenario.serviceCode,
            carrierScenario,
            scenario.carrierAccount.pickupMapping,
            originGeo,
            destinationGeo,
            scenario.zoneEtaDays,
            scenario.carrierAccount.environment,
          );
        } else {
          return { kind: 'FAILED', reason: 'NO_QUOTE' };
        }
      } else {
        return { kind: 'FAILED', reason: 'NO_QUOTE' };
      }

      const fee = quoteResult.quotedPriceVnd;
      if (fee === null || !Number.isSafeInteger(fee) || fee <= 0) {
        return { kind: 'FAILED', reason: 'NO_QUOTE' };
      }
      return {
        kind: 'PRICED',
        amountVnd: String(fee),
        deliveryDays: quoteResult.deliveryDays,
      };
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        (error.category === 'DEPENDENCY_UNAVAILABLE' ||
          error.category === 'DEPENDENCY_TIMEOUT' ||
          error.code === 'CARRIER.TEMPORARILY_UNAVAILABLE')
      ) {
        return { kind: 'FAILED', reason: 'TEMPORARY' };
      }
      if (error instanceof Error && error.message.startsWith('RATE_QUOTE.')) {
        if (
          [
            'RATE_QUOTE.GHN_WARD_NOT_FOUND',
            'RATE_QUOTE.WARD_DIVISION_REQUIRED',
            'RATE_QUOTE.GHTK_PICKUP_MAPPING_REQUIRED',
          ].includes(error.message)
        ) {
          return { kind: 'FAILED', reason: 'ADDRESS_UNMAPPED' };
        }
        return { kind: 'FAILED', reason: 'NO_QUOTE' };
      }
      return { kind: 'FAILED', reason: 'TEMPORARY' };
    }
  }
}
