import { Injectable } from '@nestjs/common';
import axios, { AxiosError } from 'axios';

import { ApplicationError } from '@orca/shared';

import {
  CarrierPingHttpClient,
  type CarrierPingHttpRequest,
  type CarrierPingHttpResponse,
} from '../ports/carrier-ping-http.client';

@Injectable()
export class AxiosCarrierPingClient extends CarrierPingHttpClient {
  override async request(
    input: CarrierPingHttpRequest,
  ): Promise<CarrierPingHttpResponse> {
    try {
      const response = await axios.request<unknown>({
        method: input.method,
        url: input.url,
        headers: input.headers,
        data: input.data,
        params: input.params,
        timeout: input.timeoutMs,
        maxRedirects: 0,
        maxContentLength: 65536,
        maxBodyLength: 65536,
        validateStatus: () => true,
      });
      return { status: response.status, data: response.data };
    } catch (error: unknown) {
      if (isTimeoutError(error)) {
        throw new ApplicationError({
          category: 'DEPENDENCY_TIMEOUT',
          code: 'CARRIER.REQUEST_TIMEOUT',
          message: 'Carrier ping did not respond within 8 seconds.',
          messageKey: 'common.dependencyTimeout',
          retryable: true,
          cause: error,
        });
      }
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'CARRIER.TEMPORARILY_UNAVAILABLE',
        message: 'Carrier ping endpoint is temporarily unavailable.',
        messageKey: 'common.dependencyUnavailable',
        retryable: true,
        cause: error,
      });
    }
  }
}

function isTimeoutError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }
  const axiosError = error as AxiosError;
  return (
    axiosError.code === 'ECONNABORTED' ||
    axiosError.code === 'ETIMEDOUT' ||
    axiosError.message.includes('timeout')
  );
}
