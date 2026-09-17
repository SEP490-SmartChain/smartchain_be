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
    } catch (error: unknown) {
      const latencyMs = Math.max(1, this.clock.now().getTime() - startedAt);
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown connection error.';
      this.logger.warn(
        `Ping failed for carrier ${carrierCode} (${environment}): ${errorMessage}`,
      );
      return {
        status: CarrierCredentialStatus.FAILED,
        latencyMs,
        message: `Connection error: ${errorMessage}`,
      };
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
    // GHN API contract: { code: 200, message: "Success", data: [...] }
    // Require explicit code === 200; missing code field is treated as failure
    // (e.g. proxy returning HTTP 200 with error body would previously pass).
    if (response.status === 200 && body?.['code'] === 200) {
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to GHN (${environment}, HTTP 200, code:200, ${latencyMs}ms)`,
      };
    }

    const failureReason =
      typeof body?.['message'] === 'string'
        ? body['message']
        : `GHN returned HTTP ${response.status}`;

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
      headers: { Token: token },
      params: {
        pick_province: 'Hà Nội',
        pick_district: 'Quận Cầu Giấy',
        province: 'TP. Hồ Chí Minh',
        district: 'Quận 1',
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

    const failureReason =
      typeof body?.['message'] === 'string'
        ? body['message']
        : `GHTK returned HTTP ${response.status}`;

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
    // Viettel Post API contract: { status: 200, error: false, data: [...] }
    // Require explicit status === 200; undefined status field is treated as failure.
    if (response.status === 200 && body?.['status'] === 200) {
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to Viettel Post (${environment}, HTTP 200, status:200, ${latencyMs}ms)`,
      };
    }

    const failureReason =
      typeof body?.['message'] === 'string'
        ? body['message']
        : `Viettel Post returned HTTP ${response.status}`;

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
    // J&T Express: require HTTP 200 AND a non-null response body object.
    // Bare HTTP 200 with empty/null body (e.g. from proxy) is insufficient.
    const hasValidBody =
      body !== null && body !== undefined && typeof body === 'object';
    if (response.status === 200 && hasValidBody) {
      return {
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs,
        message: `Successfully connected to J&T Express (${environment}, HTTP 200, ${latencyMs}ms)`,
      };
    }

    return {
      status: CarrierCredentialStatus.FAILED,
      latencyMs,
      message: `J&T Express authentication failed: HTTP ${response.status}`,
    };
  }
}
