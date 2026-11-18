import { readResponse } from './demand-forecast-response';
import { record, text } from './demand-market-insight';

export type DemandSearchProviderName = 'tavily' | 'brave' | 'google';

export interface DemandSearchResult {
  readonly title: string;
  readonly uri: string;
  readonly snippet: string;
}

export interface DemandSearchConfig {
  readonly provider: DemandSearchProviderName;
  readonly endpoint: URL;
  readonly apiKey: string;
  /** Google Programmable Search engine id (`cx`); unused by the other providers. */
  readonly engineId: string | null;
  readonly timeoutMs: number;
}

const RESPONSE_LIMIT_BYTES = 512 * 1024;
const MAX_RESULTS_PER_QUERY = 8;
export const DEFAULT_SEARCH_ENDPOINT: Record<DemandSearchProviderName, string> =
  {
    tavily: 'https://api.tavily.com/search',
    brave: 'https://api.search.brave.com/res/v1/web/search',
    google: 'https://www.googleapis.com/customsearch/v1',
  };

function toResult(
  title: unknown,
  uri: unknown,
  snippet: unknown,
): DemandSearchResult | null {
  const link = text(uri, 2048);
  if (!link || !URL.canParse(link) || new URL(link).protocol !== 'https:')
    return null;
  return {
    title: text(title, 300) ?? new URL(link).hostname,
    uri: link,
    snippet: (typeof snippet === 'string' ? snippet : '').trim().slice(0, 500),
  };
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Maps each provider's response onto the same shape; anything else is dropped. */
export function parseSearchResults(
  provider: DemandSearchProviderName,
  raw: unknown,
): DemandSearchResult[] {
  const body = record(raw);
  const entries =
    provider === 'tavily'
      ? list(body?.['results']).map((entry) => {
          const item = record(entry);
          return toResult(item?.['title'], item?.['url'], item?.['content']);
        })
      : provider === 'brave'
        ? list(record(body?.['web'])?.['results']).map((entry) => {
            const item = record(entry);
            return toResult(
              item?.['title'],
              item?.['url'],
              item?.['description'],
            );
          })
        : list(body?.['items']).map((entry) => {
            const item = record(entry);
            return toResult(item?.['title'], item?.['link'], item?.['snippet']);
          });
  return entries.filter((entry) => entry !== null);
}

function buildRequest(
  config: DemandSearchConfig,
  query: string,
): { url: URL; init: RequestInit } {
  const signal = AbortSignal.timeout(config.timeoutMs);
  const base = { redirect: 'error' as const, signal };
  if (config.provider === 'tavily') {
    return {
      url: config.endpoint,
      init: {
        ...base,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query,
          search_depth: 'basic',
          max_results: MAX_RESULTS_PER_QUERY,
          include_answer: false,
        }),
      },
    };
  }
  const url = new URL(config.endpoint);
  if (config.provider === 'brave') {
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(MAX_RESULTS_PER_QUERY));
    url.searchParams.set('country', 'VN');
    url.searchParams.set('search_lang', 'vi');
    return {
      url,
      init: {
        ...base,
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': config.apiKey,
        },
      },
    };
  }
  // Google only accepts the key as a query parameter: never log this URL.
  url.searchParams.set('key', config.apiKey);
  url.searchParams.set('cx', config.engineId ?? '');
  url.searchParams.set('q', query);
  url.searchParams.set('num', String(MAX_RESULTS_PER_QUERY));
  url.searchParams.set('lr', 'lang_vi');
  return { url, init: { ...base, method: 'GET' } };
}

/**
 * Runs one web search. Returns null on a transport or provider failure so the caller can
 * report "research unavailable"; throws only for programming errors.
 */
export async function searchMarket(
  config: DemandSearchConfig,
  query: string,
  onFailure: (reason: string) => void,
): Promise<DemandSearchResult[] | null> {
  const { url, init } = buildRequest(config, query);
  try {
    const response = await fetch(url.href, init);
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => undefined);
      onFailure(`${config.provider} search returned HTTP ${response.status}`);
      return null;
    }
    const raw = await readResponse(response.body, RESPONSE_LIMIT_BYTES);
    if (raw === null) {
      onFailure(`${config.provider} search response too large`);
      return null;
    }
    return parseSearchResults(config.provider, JSON.parse(raw));
  } catch (error) {
    if (
      error instanceof TypeError ||
      error instanceof SyntaxError ||
      (error instanceof DOMException &&
        ['AbortError', 'TimeoutError'].includes(error.name))
    ) {
      onFailure(`${config.provider} search failed: ${error.name}`);
      return null;
    }
    throw error;
  }
}
