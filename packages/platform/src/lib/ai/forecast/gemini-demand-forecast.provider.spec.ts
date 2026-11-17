import { ConfigService } from '@nestjs/config';

import type { DemandForecastInput } from '@orca/shared';

import { DemandForecastProvider } from './demand-forecast.provider';
import { selectDemandForecastModel } from './demand-forecast-provider.module';
import { GeminiDemandForecastProvider } from './gemini-demand-forecast.provider';
import { SearchGroundedDemandForecastProvider } from './search-grounded-demand-forecast.provider';

const dates = Array.from({ length: 30 }, (_, index) =>
  new Date(Date.UTC(2026, 10, index + 1)).toISOString().slice(0, 10),
);
const baseline = dates.map((date) => ({ date, units: 10 }));
const input: DemandForecastInput = {
  history: [{ date: '2026-10-31', units: 999 }],
  horizonDays: 30,
  context: { productName: 'Mứt dừa non 500g', region: 'CENTRAL', baseline },
};
const values: Record<string, string | number> = {
  DEMAND_FORECAST_ENDPOINT: 'https://gemini.example.test/v1beta/',
  DEMAND_FORECAST_API_KEY: 'synthetic-gemini-key',
  DEMAND_FORECAST_MODEL_ID: 'gemini-test-flash',
  DEMAND_FORECAST_TIMEOUT_MS: 1000,
};
const insight = {
  adjustmentPct: 20,
  summary: 'Nhu cầu mứt tăng mạnh trước Tết.',
  factors: [
    { text: 'Mùa mua sắm Tết bắt đầu từ tháng 12.', impact: 'UP' },
    { text: 'Không rõ tác động thời tiết.', impact: 'NEUTRAL' },
  ],
};

function envelope({
  answer = '```json\n' + JSON.stringify(insight) + '\n```',
  finishReason = 'STOP',
  chunks = [
    { web: { uri: 'https://news.example.test/tet', title: 'Tết 2027' } },
    { web: { uri: 'https://news.example.test/tet', title: 'Duplicate' } },
    { web: { uri: 'http://insecure.example.test/a', title: 'Insecure' } },
  ] as unknown[],
} = {}): Record<string, unknown> {
  return {
    candidates: [
      {
        content: { role: 'model', parts: [{ text: answer }] },
        finishReason,
        groundingMetadata: {
          webSearchQueries: ['mứt dừa tết 2027'],
          groundingChunks: chunks,
          searchEntryPoint: { renderedContent: '<div>suggestions</div>' },
        },
      },
    ],
  };
}

describe('GeminiDemandForecastProvider', () => {
  let provider: GeminiDemandForecastProvider;
  let fetchMock: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;

  beforeEach(() => {
    provider = new GeminiDemandForecastProvider(new ConfigService(values));
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => jest.restoreAllMocks());

  const respond = (body: unknown, init: ResponseInit = {}) =>
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), init));

  it('scales the local baseline by the grounded adjustment and keeps its sources', async () => {
    respond(envelope());

    const result = await provider.predict(input);

    expect(result).toEqual({
      modelVersion: 'gemini/gemini-test-flash+google-search',
      forecast: dates.map((date) => ({ date, units: 12 })),
      market: {
        mode: 'WEB_SEARCH',
        adjustmentPct: 20,
        summary: insight.summary,
        factors: insight.factors,
        sources: [{ title: 'Tết 2027', uri: 'https://news.example.test/tet' }],
        searchSuggestionsHtml: '<div>suggestions</div>',
      },
    });
  });

  it('calls generateContent with Google Search and sends no sales figures', async () => {
    respond(envelope());

    await provider.predict(input);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://gemini.example.test/v1beta/models/gemini-test-flash:generateContent',
    );
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(
      'synthetic-gemini-key',
    );
    const body = String(init?.body);
    expect(JSON.parse(body).tools).toEqual([{ googleSearch: {} }]);
    expect(body).toContain('Mứt dừa non 500g');
    expect(body).toContain('2026-11-01');
    expect(body).not.toContain('999');
  });

  it.each([
    ['no web sources', envelope({ chunks: [] })],
    [
      'only insecure sources',
      envelope({ chunks: [{ web: { uri: 'http://a.test' } }] }),
    ],
    ['truncated output', envelope({ finishReason: 'MAX_TOKENS' })],
    ['non-JSON answer', envelope({ answer: 'Nhu cầu sẽ tăng.' })],
    [
      'adjustment above 50%',
      envelope({ answer: JSON.stringify({ ...insight, adjustmentPct: 80 }) }),
    ],
    [
      'missing summary',
      envelope({ answer: JSON.stringify({ adjustmentPct: 5, factors: [] }) }),
    ],
    ['blocked prompt', { promptFeedback: { blockReason: 'SAFETY' } }],
  ])('returns null for %s', async (_case, body) => {
    respond(body);

    await expect(provider.predict(input)).resolves.toBeNull();
  });

  it('drops malformed factors but keeps the grounded insight', async () => {
    respond(
      envelope({
        answer: JSON.stringify({
          ...insight,
          factors: [...insight.factors, { text: 'x', impact: 'SIDEWAYS' }, 42],
        }),
      }),
    );

    const result = await provider.predict(input);

    expect(result?.market?.factors).toEqual(insight.factors);
  });

  it.each([400, 429, 503])(
    'returns null for HTTP %s without retrying',
    async (status) => {
      respond({ error: { message: 'synthetic' } }, { status });

      await expect(provider.predict(input)).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it('returns null for a timeout', async () => {
    fetchMock.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));

    await expect(provider.predict(input)).resolves.toBeNull();
  });

  it('returns null without calling the network when no product context is given', async () => {
    await expect(
      provider.predict({ history: input.history, horizonDays: 30 }),
    ).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['plain HTTP endpoint', { DEMAND_FORECAST_ENDPOINT: 'http://gemini.test' }],
    [
      'endpoint with key in query',
      { DEMAND_FORECAST_ENDPOINT: 'https://gemini.test/v1beta?key=leak' },
    ],
    ['model path injection', { DEMAND_FORECAST_MODEL_ID: '../other' }],
  ])(
    'rejects invalid configuration (%s) without calling the network',
    async (_case, override) => {
      const invalid = new GeminiDemandForecastProvider(
        new ConfigService({ ...values, ...override }),
      );

      await expect(invalid.predict(input)).rejects.toThrow(
        'Invalid demand forecast provider configuration',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});

describe('selectDemandForecastModel', () => {
  const http = new DemandForecastProvider(new ConfigService({}));
  const gemini = new GeminiDemandForecastProvider(new ConfigService({}));
  const research = new SearchGroundedDemandForecastProvider(
    new ConfigService({}),
  );
  // ConfigService prefers process.env; a developer .env must not decide the default case.
  const saved = process.env['DEMAND_FORECAST_PROVIDER'];
  beforeEach(() => delete process.env['DEMAND_FORECAST_PROVIDER']);
  afterEach(() => {
    if (saved === undefined) delete process.env['DEMAND_FORECAST_PROVIDER'];
    else process.env['DEMAND_FORECAST_PROVIDER'] = saved;
  });

  it.each([
    [{}, http],
    [{ DEMAND_FORECAST_PROVIDER: 'http' }, http],
    [{ DEMAND_FORECAST_PROVIDER: 'gemini' }, gemini],
    [{ DEMAND_FORECAST_PROVIDER: 'research' }, research],
  ])('returns the configured provider for %o', (env, expected) => {
    expect(
      selectDemandForecastModel(new ConfigService(env), http, gemini, research),
    ).toBe(expected);
  });

  it('rejects an unknown provider at startup', () => {
    expect(() =>
      selectDemandForecastModel(
        new ConfigService({ DEMAND_FORECAST_PROVIDER: 'openai' }),
        http,
        gemini,
        research,
      ),
    ).toThrow('DEMAND_FORECAST_PROVIDER must be http, gemini or research');
  });
});
