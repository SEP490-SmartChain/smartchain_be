import { Injectable, Logger } from '@nestjs/common';
import { CarrierAccountStatus, DeploymentEnvironment } from '@prisma/client';

import {
  PrismaService,
  type OrcaPlatformRlsContext,
  type OrcaSystemRlsContext,
} from '@orca/db';

import { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import { CredentialCrypto } from '../adapters/credential-crypto';
import { CarrierPingHttpClient } from '../ports/carrier-ping-http.client';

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

interface GhtkSlot {
  date?: unknown;
  work_shift?: unknown;
  time_to?: unknown;
}

interface GhtkPickTimeResponse {
  success?: unknown;
  data?: { express?: { pick_up?: GhtkSlot[] | null } | null } | null;
}

interface GhtkDeliverTimeResponse {
  success?: unknown;
  data?: Record<string, { deliver?: GhtkSlot[] | null } | null> | null;
}

/** GHTK's delivery estimate depends on the route and pickup shift, not the parcel, so one lookup serves every weight. */
const GHTK_ETA_TTL_MS = 30 * 60 * 1000;
const GHTK_ETA_CACHE_LIMIT = 2000;
/** GHTK reports slot times as Vietnam local time without an offset. */
const GHTK_TIME = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?$/;

function ghtkSlotEnd(slot: GhtkSlot): number | null {
  const raw =
    typeof slot.time_to === 'string'
      ? slot.time_to
      : typeof slot.date === 'string'
        ? `${slot.date} 23:59:59`
        : null;
  const match = raw ? GHTK_TIME.exec(raw.trim()) : null;
  if (!match) return null;
  const at = Date.parse(`${match[1]}T${match[2] ?? '23:59:59'}+07:00`);
  return Number.isFinite(at) ? at : null;
}

/** Earliest promised delivery per GHTK transport ("road", "fly"); a transport GHTK does not run on the route is absent. */
export function ghtkEtaByTransport(
  body: GhtkDeliverTimeResponse | null,
): Map<string, number> {
  const result = new Map<string, number>();
  if (body?.success !== true || !body.data || typeof body.data !== 'object')
    return result;
  for (const [transport, value] of Object.entries(body.data)) {
    const ends = (Array.isArray(value?.deliver) ? value.deliver : [])
      .map(ghtkSlotEnd)
      .filter((at): at is number => at !== null);
    if (ends.length) result.set(transport.toLowerCase(), Math.min(...ends));
  }
  return result;
}

/** GHN's answer when it does not know the receiver ward of a new two-level address. */
const GHN_UNKNOWN_WARD = /phường\/xã người nhận không tồn tại/iu;

function quoteError(code: string): Error {
  return new Error(`RATE_QUOTE.${code}`);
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
  private readonly ghtkEtaCache = new Map<
    string,
    {
      readonly expiresAt: number;
      readonly eta: Promise<ReadonlyMap<string, number>>;
    }
  >();

  constructor(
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
    const credentials = this.crypto.decrypt(account.encryptedCredentials);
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
      );
    if (account.orcaCarrier.code === 'GHTK')
      return this.quoteGhtk(
        account.id,
        baseUrl,
        credentials,
        service.code,
        scenario,
        account.pickupMapping,
        originGeo,
        destinationGeo,
      );
    throw quoteError('CARRIER_NOT_SUPPORTED');
  }

  private async quoteGhn(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    serviceCode: string,
    scenario: CarrierQuoteScenario,
    origin: GeoNode,
    destination: GeoNode,
  ): Promise<CarrierQuoteResult> {
    const shopId = String(credentials['shopId'] ?? '').trim();
    const token = String(credentials['apiToken'] ?? '').trim();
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
      url: `${baseUrl}/v2/shipping-order/preview`,
      headers,
      data: request,
      timeoutMs: 8000,
    });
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
        service: amount(fee?.main_service) ?? 0,
        insurance: amount(fee?.insurance) ?? 0,
        cod: amount(fee?.cod_fee) ?? 0,
        pickupStation: amount(fee?.station_pu) ?? 0,
        deliveryStation: amount(fee?.station_do) ?? 0,
        return: amount(fee?.return) ?? 0,
      },
    };
  }

  private async quoteGhtk(
    accountId: string,
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    serviceCode: string,
    scenario: CarrierQuoteScenario,
    pickupValue: unknown,
    origin: GeoNode,
    destination: GeoNode,
  ): Promise<CarrierQuoteResult> {
    const pickup =
      pickupValue &&
      typeof pickupValue === 'object' &&
      !Array.isArray(pickupValue)
        ? (pickupValue as Record<string, unknown>)
        : {};
    const token = String(credentials['apiToken'] ?? '').trim();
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
    const pickAddressId = mapped('pick_address_id');
    if (pickAddressId) params['pick_address_id'] = pickAddressId;
    // The district is optional in GHTK's fee API and absent from two-level addresses.
    const pickDistrict = mapped('pick_district');
    if (pickDistrict) params['pick_district'] = pickDistrict;
    const partner = String(credentials['partnerCode'] ?? '').trim();
    const response = await this.http.request({
      method: 'GET',
      url: `${baseUrl}/services/shipment/fee`,
      headers: {
        Token: token,
        ...(partner ? { 'X-Client-Source': partner } : {}),
      },
      params,
      timeoutMs: 8000,
    });
    const body = response.data as GhtkFeeResponse | null;
    if (response.status !== 200 || body?.success !== true || !body.fee) {
      this.logger.warn(
        `GHTK fee rejected: http=${response.status} body=${JSON.stringify(response.data).slice(0, 400)}`,
      );
      throw quoteError('GHTK_QUOTE_REJECTED');
    }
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
    const etaByTransport = await this.ghtkEta(
      accountId,
      baseUrl,
      {
        Token: token,
        ...(partner ? { 'X-Client-Source': partner } : {}),
      },
      {
        pick_province: pickProvince,
        pick_ward: pickWard,
        ...(pickDistrict ? { pick_district: pickDistrict } : {}),
        customer_province: province,
        customer_ward: destination.name,
      },
    );
    const etaAt = etaByTransport.get(serviceCode.toLowerCase());
    return {
      quotedPriceVnd: fee,
      deliveryDays:
        etaAt === undefined
          ? null
          : Math.max(0, (etaAt - Date.now()) / 86_400_000),
      isDeliverable: true,
      feeBreakdown: {
        fee,
        insurance: amount(body.fee.insurance_fee) ?? 0,
        extraFeeCount: extraFees,
      },
    };
  }

  /**
   * The fee API has no delivery estimate, so the earliest pickup shift is looked up and the delivery
   * shifts for that pickup are read. Both calls accept two-level addresses (no district). A failed
   * lookup leaves the estimate empty instead of failing the price.
   */
  private ghtkEta(
    accountId: string,
    baseUrl: string,
    headers: Readonly<Record<string, string>>,
    route: Readonly<Record<string, string>>,
  ): Promise<ReadonlyMap<string, number>> {
    const now = Date.now();
    const key = [
      accountId,
      ...Object.entries(route)
        .sort()
        .map(([k, v]) => `${k}=${v}`),
    ].join('|');
    const cached = this.ghtkEtaCache.get(key);
    if (cached && cached.expiresAt > now) return cached.eta;
    if (this.ghtkEtaCache.size >= GHTK_ETA_CACHE_LIMIT) {
      for (const [entryKey, entry] of this.ghtkEtaCache)
        if (entry.expiresAt <= now) this.ghtkEtaCache.delete(entryKey);
      if (this.ghtkEtaCache.size >= GHTK_ETA_CACHE_LIMIT)
        this.ghtkEtaCache.clear();
    }
    const eta = this.fetchGhtkEta(baseUrl, headers, route).catch(
      (error: unknown) => {
        this.ghtkEtaCache.delete(key);
        this.logger.warn(
          `GHTK delivery estimate unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
        return new Map<string, number>();
      },
    );
    this.ghtkEtaCache.set(key, { expiresAt: now + GHTK_ETA_TTL_MS, eta });
    return eta;
  }

  private async fetchGhtkEta(
    baseUrl: string,
    headers: Readonly<Record<string, string>>,
    route: Readonly<Record<string, string>>,
  ): Promise<ReadonlyMap<string, number>> {
    const pickTime = await this.http.request({
      method: 'GET',
      url: `${baseUrl}/services/shipment/pick-time`,
      headers,
      params: route,
      timeoutMs: 8000,
    });
    const pickBody = pickTime.data as GhtkPickTimeResponse | null;
    const slot = (
      pickTime.status === 200 && pickBody?.success === true
        ? (pickBody.data?.express?.pick_up ?? [])
        : []
    ).find(
      (row) =>
        typeof row.date === 'string' && typeof row.work_shift === 'number',
    );
    if (!slot)
      throw new Error(
        `pick-time http=${pickTime.status} body=${JSON.stringify(pickTime.data).slice(0, 300)}`,
      );
    const deliverTime = await this.http.request({
      method: 'GET',
      url: `${baseUrl}/services/shipment/deliver-time`,
      headers,
      params: {
        ...route,
        pick_date: String(slot.date).slice(0, 10),
        pick_work_shift: Number(slot.work_shift),
      },
      timeoutMs: 8000,
    });
    if (deliverTime.status !== 200)
      throw new Error(
        `deliver-time http=${deliverTime.status} body=${JSON.stringify(deliverTime.data).slice(0, 300)}`,
      );
    return ghtkEtaByTransport(
      deliverTime.data as GhtkDeliverTimeResponse | null,
    );
  }
}
