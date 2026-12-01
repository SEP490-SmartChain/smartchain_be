import { Injectable } from '@nestjs/common';
import axios from 'axios';
import { bookingError } from '../domain/carrier-booking.errors';
import {
  CarrierBookingHttpClient,
  type BookingHttpRequest,
} from '../ports/carrier-booking.client';

@Injectable()
export class AxiosCarrierBookingHttpClient extends CarrierBookingHttpClient {
  override async request(
    input: BookingHttpRequest,
  ): Promise<{ status: number; data: unknown }> {
    try {
      const response = await axios.request<unknown>({
        method: input.method,
        url: input.url,
        headers: input.headers,
        params: input.params,
        data: input.data,
        timeout: input.timeoutMs ?? 8000,
        maxRedirects: 0,
        maxBodyLength: 65536,
        maxContentLength: 262144,
        validateStatus: () => true,
      });
      return { status: response.status, data: response.data };
    } catch {
      // Axios errors contain token headers and recipient PII. Do not retain them in causes/logs.
      throw bookingError('CARRIER_OUTCOME_UNCERTAIN', 'DEPENDENCY_TIMEOUT');
    }
  }
}
