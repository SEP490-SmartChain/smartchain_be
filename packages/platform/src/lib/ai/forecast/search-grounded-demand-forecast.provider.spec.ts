import { ConfigService } from '@nestjs/config';

import type { DemandForecastInput } from '@orca/shared';

import { shoppingEventsInWindow } from './demand-market-insight';
import { parseSearchResults } from './demand-market-search';
import { SearchGroundedDemandForecastProvider } from './search-grounded-demand-forecast.provider';

const dates = Array.from({ length: 30 }, (_, index) =>
  new Date(Date.UTC(2026, 10, index + 1)).toISOString().slice(0, 10),
);
const input: DemandForecastInput = {
  history: [{ date: '2026-10-31', units: 999 }],
  horizonDays: 30,
  context: {
    productName: 'Mứt dừa non 500g',
    region: 'CENTRAL',
    baseline: dates.map((date) => ({ date, units: 10 })),
  },
};
const base: Record<string, string | number> = {
  DEMAND_FORECAST_LLM_PROTOCOL: 'openai',
  DEMAND_FORECAST_ENDPOINT: 'https://llm.example.test/',
  DEMAND_FORECAST_API_KEY: 'synthetic-llm-key',
  DEMAND_FORECAST_MODEL_ID: 'deepseek-chat',
  DEMAND_FORECAST_TIMEOUT_MS: 1000,
};
const search = {
  DEMAND_FORECAST_SEARCH_PROVIDER: 'tavily',
  DEMAND_FORECAST_SEARCH_API_KEY: 'synthetic-search-key',
};
const answer = {
  adjustmentPct: 20,
  summary: 'Nhu cầu tăng trước Tết.',
  analysis: 'Chưa có dữ liệu về đối thủ; mức điều chỉnh dựa trên mùa vụ.',
  factors: [{ text: 'Mùa Tết đến gần.', impact: 'UP' }],
  sourceIds: [1, 1, 99],
};
const tavily = {
  results: [
    { title: 'Tết 2027', url: 'https://news.example.test/tet', content: 'a' },
    { title: 'Insecure', url: 'http://news.example.test/x', content: 'b' },
  ],
};
const completion = (content: unknown, finish = 'stop') =>
  new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: finish,
          message: { content: JSON.stringify(content) },
        },
      ],
    }),
  );

describe('SearchGroundedDemandForecastProvider', () => {
  let fetchMock: jest.SpyInstance<
    ReturnType<typeof fetch>,
    Parameters<typeof fetch>
  >;
  const make = (extra: Record<string, string | number> = {}) =>
    new SearchGroundedDemandForecastProvider(
      new ConfigService({ ...base, ...extra }),
    );

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('web mode: searches, scales the baseline and cites only real results', async () => {
    fetchMock.mockImplementation(async (url) =>
      String(url).includes('tavily')
        ? new Response(JSON.stringify(tavily))
        : completion(answer),
    );

    const result = await make(search).predict(input);

    // One search per run keeps the provider quota cost predictable.
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes('tavily')),
    ).toHaveLength(1);
    expect(result?.modelVersion).toBe('openai/deepseek-chat+tavily-search');
    expect(result?.forecast[0]).toEqual({ date: '2026-11-01', units: 12 });
    expect(result?.market).toMatchObject({
      mode: 'WEB_SEARCH',
      adjustmentPct: 20,
      sources: [{ title: 'Tết 2027', uri: 'https://news.example.test/tet' }],
    });
    const llmCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('llm.example.test'),
    );
    expect(String(llmCall?.[0])).toBe(
      'https://llm.example.test/chat/completions',
    );
    expect(new Headers(llmCall?.[1]?.headers).get('Authorization')).toBe(
      'Bearer synthetic-llm-key',
    );
    expect(String(llmCall?.[1]?.body)).not.toContain('999');
  });

  it('web mode: returns null when the search fails or the model cites nothing', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 429 }));
    await expect(make(search).predict(input)).resolves.toBeNull();

    fetchMock.mockImplementation(async (url) =>
      String(url).includes('tavily')
        ? new Response(JSON.stringify(tavily))
        : completion({ ...answer, sourceIds: [] }),
    );
    await expect(make(search).predict(input)).resolves.toBeNull();
  });

  it('knowledge mode: no search call, no sources, labelled KNOWLEDGE', async () => {
    fetchMock.mockResolvedValue(completion({ ...answer, sourceIds: [1] }));

    const result = await make().predict(input);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result?.modelVersion).toBe('openai/deepseek-chat+knowledge');
    expect(result?.market).toMatchObject({
      mode: 'KNOWLEDGE',
      adjustmentPct: 20,
      analysis: answer.analysis,
      sources: [],
    });
  });

  it('rejects an out-of-range adjustment and an unfinished answer', async () => {
    fetchMock.mockResolvedValueOnce(
      completion({ ...answer, adjustmentPct: 90 }),
    );
    await expect(make().predict(input)).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(completion(answer, 'length'));
    await expect(make().predict(input)).resolves.toBeNull();
  });

  it('uses generateContent without tools for the gemini protocol', async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: JSON.stringify(answer) }] },
            },
          ],
        }),
      ),
    );

    await make({
      DEMAND_FORECAST_LLM_PROTOCOL: 'gemini',
      DEMAND_FORECAST_ENDPOINT: 'https://gemini.example.test/v1beta',
      DEMAND_FORECAST_MODEL_ID: 'gemini-test',
    }).predict(input);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe(
      'https://gemini.example.test/v1beta/models/gemini-test:generateContent',
    );
    expect(JSON.parse(String(init?.body)).tools).toBeUndefined();
  });

  it('rejects invalid configuration', async () => {
    await expect(
      make({
        DEMAND_FORECAST_ENDPOINT: 'http://insecure.example.test',
      }).predict(input),
    ).rejects.toThrow('Invalid demand forecast provider configuration');
    await expect(
      make({ ...search, DEMAND_FORECAST_SEARCH_PROVIDER: 'google' }).predict(
        input,
      ),
    ).rejects.toThrow('Invalid demand forecast provider configuration');
  });
});

describe('parseSearchResults', () => {
  it('maps tavily, brave and google and drops non-https links', () => {
    expect(parseSearchResults('tavily', tavily)).toHaveLength(1);
    expect(
      parseSearchResults('brave', {
        web: {
          results: [
            { title: 'B', url: 'https://b.example.test', description: 'd' },
          ],
        },
      }),
    ).toEqual([{ title: 'B', uri: 'https://b.example.test', snippet: 'd' }]);
    expect(
      parseSearchResults('google', {
        items: [
          { title: 'G', link: 'https://g.example.test', snippet: 's' },
          { title: 'X', link: 'ftp://g.example.test', snippet: 's' },
        ],
      }),
    ).toEqual([{ title: 'G', uri: 'https://g.example.test', snippet: 's' }]);
    expect(parseSearchResults('brave', null)).toEqual([]);
  });
});

describe('knowledge mode safeguards', () => {
  afterEach(() => jest.restoreAllMocks());

  it('clamps an over-confident adjustment to the general-knowledge cap', async () => {
    jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(completion({ ...answer, adjustmentPct: 40 }));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await new SearchGroundedDemandForecastProvider(
      new ConfigService(base),
    ).predict(input);

    expect(result?.market?.adjustmentPct).toBe(20);
    expect(result?.forecast[0]).toEqual({ date: '2026-11-01', units: 12 });
  });
});

describe('shoppingEventsInWindow', () => {
  it('lists only events inside the window, with Black Friday computed per year', () => {
    expect(shoppingEventsInWindow('2026-11-17', '2026-12-16')).toEqual([
      '27/11/2026: Black Friday',
      '12/12/2026: 12/12 siêu sale 12.12',
    ]);
    expect(shoppingEventsInWindow('2026-12-17', '2027-01-15')).toEqual([]);
    expect(shoppingEventsInWindow('2027-11-01', '2027-11-30')).toEqual([
      '11/11/2027: 11/11 siêu sale 11.11',
      '26/11/2027: Black Friday',
    ]);
  });
});
