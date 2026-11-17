import { Injectable, Logger } from '@nestjs/common';
import { CarrierCredentialStatus, DeploymentEnvironment } from '@prisma/client';

import { CatalogClock } from '../adapters/catalog-clock';
import { CarrierEndpointResolver } from '../adapters/carrier-endpoint.resolver';
import { carrierNotFound } from '../domain/carrier-credential.errors';
import {
  CarrierPingHttpClient,
  type CarrierPingHttpRequest,
} from '../ports/carrier-ping-http.client';

export interface PingResult {
  readonly status: CarrierCredentialStatus;
  readonly latencyMs: number;
  readonly message: string;
}

@Injectable()
export class CarrierPingService {
  private readonly logger = new Logger(CarrierPingService.name);
  private static readonly TIMEOUT_MS = 8000;

  constructor(
    private readonly httpClient: CarrierPingHttpClient,
    private readonly endpointResolver: CarrierEndpointResolver,
    private readonly clock: CatalogClock,
  ) {}

  /**
   * Performs live ping test against the carrier external API.
   * Zero backdoor policy: absolutely no mock bypass in production code.
   */
  async ping(
    carrierCode: string,
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
  ): Promise<PingResult> {
    const startedAt = this.clock.now().getTime();
    const normalizedCode = carrierCode.toUpperCase().trim();

    try {
      const baseUrl = await this.endpointResolver.resolveBaseUrl(
        normalizedCode,
        environment,
      );

      switch (normalizedCode) {
        case 'GHN':
          return await this.pingGhn(
            baseUrl,
            credentials,
            environment,
            startedAt,
          );

        case 'GHTK':
          return await this.pingGhtk(
            baseUrl,
            credentials,
            environment,
            startedAt,
          );

        case 'VIETTEL_POST':
          return await this.pingViettelPost(
            baseUrl,
            credentials,
            environment,
            startedAt,
          );

        case 'JT_EXPRESS':
          return await this.pingJtExpress(
            baseUrl,
            credentials,
            environment,
            startedAt,
          );

        default:
          throw carrierNotFound();
      }
    } catch {
      const latencyMs = Math.max(1, this.clock.now().getTime() - startedAt);
      this.logger.warn(
        `CARRIER_PING.CONNECTION_FAILED (${normalizedCode}, ${environment})`,
      );
      return {
        status: CarrierCredentialStatus.FAILED,
        latencyMs,
        message: 'Carrier connection failed.',
      };
    }
  }

  /** GHTK documents Token plus X-Client-Source (the shop/partner code) on its API requests. */
  private static ghtkHeaders(
    token: string,
    partnerCode: unknown,
  ): Record<string, string> {
    const partner = typeof partnerCode === 'string' ? partnerCode.trim() : '';
    return partner
      ? { Token: token, 'X-Client-Source': partner }
      : { Token: token };
  }

  async verifyGhtkPickup(
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
    pickupId: string,
  ): Promise<void> {
    const base = await this.endpointResolver.resolveBaseUrl(
      'GHTK',
      environment,
    );
    const response = await this.httpClient.request({
      method: 'GET',
      url: `${base}/services/shipment/list_pick_add`,
      headers: CarrierPingService.ghtkHeaders(
        String(credentials['apiToken'] ?? ''),
        credentials['partnerCode'],
      ),
      timeoutMs: CarrierPingService.TIMEOUT_MS,
    });
    const body = response.data as { success?: unknown; data?: unknown } | null;
    if (
      response.status !== 200 ||
      body?.success !== true ||
      !Array.isArray(body.data) ||
      !body.data.some(
        (row: unknown) =>
          row !== null &&
          typeof row === 'object' &&
          'pick_address_id' in row &&
          String(row.pick_address_id) === pickupId,
      )
    ) {
      throw new Error('Carrier pickup verification failed');
    }
  }

  private async pingGhn(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
    startedAt: number,
  ): Promise<PingResult> {
    const token = String(credentials['apiToken'] || '').trim();
    const shopId = credentials['shopId'];

    const headers: Record<string, string> = { Token: token };
    if (
      shopId !== undefined &&
      shopId !== null &&
      String(shopId).trim() !== ''
    ) {
      headers['ShopId'] = String(shopId).trim();
    }

    const request: CarrierPingHttpRequest = {
      method: 'GET',
      url: `${baseUrl}/v2/shop/all`,
      headers,
      timeoutMs: CarrierPingService.TIMEOUT_MS,
    };

    const response = await this.httpClient.request(request);
    const latencyMs = Math.max(1, this.clock.now().getTime() - startedAt);

    const body = response.data as Record<string, unknown> | undefined;
    if (response.status === 200 && body?.['code'] === 200) {
      // shop/all only needs the token, so a wrong ShopId must be caught against the returned list.
      const data = body['data'] as { shops?: unknown } | null | undefined;
      const shops = Array.isArray(data?.shops)
        ? (data.shops as Record<string, unknown>[])
        : null;
      const wantedShopId = headers['ShopId'];
      if (
        shops &&
        wantedShopId &&
        !shops.some(
          (shop) => String(shop['_id'] ?? shop['shop_id']) === wantedShopId,
        )
      ) {
        return {
          status: CarrierCredentialStatus.FAILED,
          latencyMs,
          message:
            'GHN authentication failed: ShopId does not belong to this token',
        };
      }
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to GHN (${environment}, HTTP 200, code:200, ${latencyMs}ms)`,
      };
    }

    const failureReason = `Carrier returned HTTP ${response.status}`;

    return {
      status: CarrierCredentialStatus.FAILED,
      latencyMs,
      message: `GHN authentication failed: ${failureReason}`,
    };
  }

  private async pingGhtk(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
    startedAt: number,
  ): Promise<PingResult> {
    const token = String(credentials['apiToken'] || '').trim();

    const request: CarrierPingHttpRequest = {
      method: 'GET',
      url: `${baseUrl}/services/shipment/fee`,
      headers: CarrierPingService.ghtkHeaders(
        token,
        credentials['partnerCode'],
      ),
      params: {
        pick_province: 'Hà Nội',
        pick_ward: 'Phường Bách Khoa',
        province: 'TP. Hồ Chí Minh',
        ward: 'Phường Bến Nghé',
        weight: 1000,
      },
      timeoutMs: CarrierPingService.TIMEOUT_MS,
    };

    const response = await this.httpClient.request(request);
    const latencyMs = Math.max(1, this.clock.now().getTime() - startedAt);

    const body = response.data as Record<string, unknown> | undefined;
    if (response.status === 200 && body?.['success'] === true) {
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to GHTK (${environment}, HTTP 200, ${latencyMs}ms)`,
      };
    }

    const failureReason = `Carrier returned HTTP ${response.status}`;

    return {
      status: CarrierCredentialStatus.FAILED,
      latencyMs,
      message: `GHTK authentication failed: ${failureReason}`,
    };
  }

  private async pingViettelPost(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
    startedAt: number,
  ): Promise<PingResult> {
    const token = String(credentials['apiToken'] || '').trim();

    const request: CarrierPingHttpRequest = {
      method: 'GET',
      url: `${baseUrl}/v2/categories/listProvince`,
      headers: { Token: token },
      timeoutMs: CarrierPingService.TIMEOUT_MS,
    };

    const response = await this.httpClient.request(request);
    const latencyMs = Math.max(1, this.clock.now().getTime() - startedAt);

    const body = response.data as Record<string, unknown> | undefined;
    if (response.status === 200 && body?.['status'] === 200) {
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to Viettel Post (${environment}, HTTP 200, status:200, ${latencyMs}ms)`,
      };
    }

    const failureReason = `Carrier returned HTTP ${response.status}`;

    return {
      status: CarrierCredentialStatus.FAILED,
      latencyMs,
      message: `Viettel Post authentication failed: ${failureReason}`,
    };
  }

  private async pingJtExpress(
    baseUrl: string,
    credentials: Readonly<Record<string, unknown>>,
    environment: DeploymentEnvironment,
    startedAt: number,
  ): Promise<PingResult> {
    const token = String(credentials['apiToken'] || '').trim();

    const request: CarrierPingHttpRequest = {
      method: 'GET',
      url: `${baseUrl}/ping`,
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: CarrierPingService.TIMEOUT_MS,
    };

    const response = await this.httpClient.request(request);
    const latencyMs = Math.max(1, this.clock.now().getTime() - startedAt);

    const body = response.data as Record<string, unknown> | null | undefined;
    const rawCode = body?.['code'];
    const isSuccessCode =
      rawCode === 1 || rawCode === '1' || rawCode === 200 || rawCode === '200';
    const isSuccessMsg =
      typeof body?.['msg'] === 'string' &&
      body['msg'].trim().toLowerCase() === 'success';

    if (response.status === 200 && (isSuccessCode || isSuccessMsg)) {
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to J&T Express (${environment}, HTTP 200, ${latencyMs}ms)`,
      };
    }

    const failureReason = `Carrier returned HTTP ${response.status}`;
    return {
      status: CarrierCredentialStatus.FAILED,
      latencyMs,
      message: `J&T Express authentication failed: ${failureReason}`,
    };
  }
}
