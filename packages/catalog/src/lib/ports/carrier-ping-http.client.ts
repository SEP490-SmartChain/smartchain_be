export interface CarrierPingHttpRequest {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly data?: unknown;
  readonly params?: Readonly<Record<string, string | number>>;
  readonly timeoutMs: number;
}

export interface CarrierPingHttpResponse {
  readonly status: number;
  readonly data: unknown;
}

export abstract class CarrierPingHttpClient {
  abstract request(
    input: CarrierPingHttpRequest,
  ): Promise<CarrierPingHttpResponse>;
}
