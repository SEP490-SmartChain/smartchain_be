import { CarrierCredentialStatus, DeploymentEnvironment } from '@prisma/client';

import { CatalogClock } from '../adapters/catalog-clock';
import { CarrierPingHttpClient } from '../ports/carrier-ping-http.client';
import { CarrierPingService } from './carrier-ping.service';

describe('CarrierPingService', () => {
  let httpClient: jest.Mocked<CarrierPingHttpClient>;
  let clock: CatalogClock;
  let service: CarrierPingService;

  beforeEach(() => {
    httpClient = {
      request: jest.fn(),
    } as unknown as jest.Mocked<CarrierPingHttpClient>;

    clock = new CatalogClock();
    service = new CarrierPingService(httpClient, clock);
  });

  it('returns CONNECTED immediately for mock bypass tokens', async () => {
    const result = await service.ping(
      'GHN',
      { apiToken: 'mock_success_test_key' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(result.message).toContain('simulated');
    expect(httpClient.request).not.toHaveBeenCalled();
  });

  it('handles GHN ping success when API returns code 200', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { code: 200, message: 'Success' },
    });

    const result = await service.ping(
      'GHN',
      { apiToken: 'ghn-valid-token', shopId: '12345' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          Token: 'ghn-valid-token',
          ShopId: '12345',
        }),
      }),
    );
  });

  it('handles GHN ping failure when API returns code 401 or error', async () => {
    httpClient.request.mockResolvedValue({
      status: 401,
      data: { code: 401, message: 'Token is invalid' },
    });

    const result = await service.ping(
      'GHN',
      { apiToken: 'invalid-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    expect(result.message).toContain('Token is invalid');
  });

  it('handles GHTK ping success when API returns success: true', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      data: { success: true, fee: { fee: 25000 } },
    });

    const result = await service.ping(
      'GHTK',
      { apiToken: 'ghtk-valid-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    expect(result.message).toContain('GHTK');
  });

  it('handles network error and timeout gracefully without throwing', async () => {
    httpClient.request.mockRejectedValue(new Error('Connection timed out'));

    const result = await service.ping(
      'VIETTEL_POST',
      { apiToken: 'vtp-token' },
      DeploymentEnvironment.SANDBOX,
    );

    expect(result.status).toBe(CarrierCredentialStatus.FAILED);
    expect(result.message).toContain('Connection timed out');
  });
});
