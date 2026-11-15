import { ConfigService } from '@nestjs/config';
import { DemandForecastProvider } from './demand-forecast.provider';

const input = {
  history: [{ date: '2026-10-31', units: 5 }],
  horizonDays: 30,
} as const;
const dates = Array.from({ length: 30 }, (_, index) =>
  new Date(Date.UTC(2026, 10, index + 1)).toISOString().slice(0, 10),
);
const forecast = dates.map((date, index) => ({ date, units: index + 1 }));
const values: Record<string, string | number> = {
  DEMAND_FORECAST_ENDPOINT: 'https://forecast.example.test/predict',
  DEMAND_FORECAST_API_KEY: 'test-key',
  DEMAND_FORECAST_MODEL_ID: 'test-model',
  DEMAND_FORECAST_TIMEOUT_MS: 1000,
};

describe('DemandForecastProvider', () => {
  let provider: DemandForecastProvider;
  let fetchMock: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;

  beforeEach(() => {
    provider = new DemandForecastProvider(new ConfigService(values));
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => jest.restoreAllMocks());

  const respond = (body: string, init: ResponseInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set('content-length', String(body.length));
    return fetchMock.mockResolvedValue(
      new Response(body, { ...init, headers }),
    );
  };
  const validBody = (overrides: object = {}) =>
    JSON.stringify({ modelVersion: 'test-model', forecast, ...overrides });

  it('posts only the approved payload and returns the 30-day forecast', async () => {
    respond(validBody());

    const extendedInput = {
      ...input,
      history: [{ ...input.history[0], sellerId: 'ignored' }],
      sellerId: 'ignored',
    };
    await expect(provider.predict(extendedInput)).resolves.toEqual({
      modelVersion: 'test-model',
      forecast,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(values.DEMAND_FORECAST_ENDPOINT);
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init?.headers);
    expect(headers.get('authorization')).toBe('Bearer test-key');
    expect(headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual(input);
  });

  it.each([
    ['wrong model', validBody({ modelVersion: 'other-model' })],
    [
      'wrong date',
      validBody({
        forecast: [{ date: '2026-12-01', units: 1 }, ...forecast.slice(1)],
      }),
    ],
    [
      'negative units',
      validBody({
        forecast: [{ ...forecast[0], units: -1 }, ...forecast.slice(1)],
      }),
    ],
    ['invalid JSON', '{'],
    ['oversize body', ' '.repeat(32_769) + validBody()],
  ])('returns null for %s', async (_name, body) => {
    respond(body);
    await expect(provider.predict(input)).resolves.toBeNull();
  });

  it('returns null for a non-2xx response', async () => {
    respond(validBody(), { status: 500 });
    await expect(provider.predict(input)).resolves.toBeNull();
  });

  it.each([
    ['TypeError', new TypeError('network down')],
    [
      'TimeoutError DOMException',
      new DOMException('timed out', 'TimeoutError'),
    ],
  ])('returns null for %s', async (_name, error) => {
    fetchMock.mockRejectedValue(error);
    await expect(provider.predict(input)).resolves.toBeNull();
  });
});
