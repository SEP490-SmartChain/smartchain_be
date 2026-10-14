import 'reflect-metadata';
import axios from 'axios';
import { AxiosCarrierBookingHttpClient } from './axios-carrier-booking.client';

jest.mock('axios');
const request = jest.mocked(axios.request);
describe('Booking HTTP transport', () => {
  it('bounds timeout, redirects, body and response; does not retry', async () => {
    request.mockResolvedValueOnce({ status: 200, data: { code: 200 } });
    await new AxiosCarrierBookingHttpClient().request({
      method: 'POST',
      url: 'https://example.invalid',
      headers: { Token: 'test-only' },
      data: {},
    });
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        timeout: 8000,
        maxRedirects: 0,
        maxBodyLength: 65536,
        maxContentLength: 262144,
      }),
    );
  });
  it('sanitizes errors containing secrets and PII and treats IO failure as uncertain', async () => {
    request.mockRejectedValueOnce(
      new Error('test-only token and synthetic address'),
    );
    await expect(
      new AxiosCarrierBookingHttpClient().request({
        method: 'POST',
        url: 'https://example.invalid',
        headers: { Token: 'test-only' },
      }),
    ).rejects.toMatchObject({
      code: 'DISPATCH.CARRIER_OUTCOME_UNCERTAIN',
      retryable: false,
      cause: undefined,
    });
  });
});
