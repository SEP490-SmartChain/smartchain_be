import { Injectable } from '@nestjs/common';
import axios from 'axios';

/** Fixed public endpoint: no seller data, credentials or caller-controlled URL. */
@Injectable()
export class OrderAddressApiClient {
  async load(): Promise<unknown> {
    const response = await axios.get<unknown>(
      'https://provinces.open-api.vn/api/v2/?depth=2',
      {
        timeout: 5000,
        maxRedirects: 0,
        maxContentLength: 2 * 1024 * 1024,
        responseType: 'json',
      },
    );
    return response.data;
  }
}
