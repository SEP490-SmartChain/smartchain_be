import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  DemandForecastModel,
  type DemandForecastContext,
  type DemandForecastInput,
  type DemandForecastPrediction,
  type DemandMarketInsight,
} from '@orca/shared';

import { readResponse } from './demand-forecast-response';
import {
  EVIDENCE_RULES,
  outputFormat,
  MAX_SOURCES,
  researchBrief,
  parseAdjustment,
  withAnalysis,
  parseFactors,
  parseJsonObject,
  record,
  text,
} from './demand-market-insight';

const MODEL_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const API_KEY = /^[A-Za-z0-9._~+/=-]+$/;
const RESPONSE_LIMIT_BYTES = 256 * 1024;
const MAX_SUGGESTIONS_HTML = 64 * 1024;
interface GeminiConfig {
  readonly url: URL;
  readonly apiKey: string;
  readonly modelId: string;
  readonly timeoutMs: number;
}

function buildPrompt(context: DemandForecastContext, from: string, to: string) {
  return [
    ...researchBrief(context, from, to),
    'Hãy tìm kiếm trên internet các yếu tố trên cho đúng giai đoạn và khu vực.',
    ...EVIDENCE_RULES,
    ...outputFormat(),
    '}',
  ].join('\n');
}

function parseInsight(raw: unknown): DemandMarketInsight | null {
  const candidates = record(raw)?.['candidates'];
  if (!Array.isArray(candidates)) return null;
  const candidate = record(candidates[0]);
  if (candidate?.['finishReason'] !== 'STOP') return null;
  const parts = record(candidate['content'])?.['parts'];
  if (!Array.isArray(parts)) return null;
  const answer = parts
    .map((part) => record(part))
    .filter((part) => part?.['thought'] !== true)
    .map((part) => (typeof part?.['text'] === 'string' ? part['text'] : ''))
    .join('');
  const json = parseJsonObject(answer);
  const parsed = parseAdjustment(json);
  if (!parsed) return null;
  const factors = parseFactors(json);

  const grounding = record(candidate['groundingMetadata']);
  const chunks = Array.isArray(grounding?.['groundingChunks'])
    ? grounding['groundingChunks']
    : [];
  const sources: { title: string; uri: string }[] = [];
  for (const chunk of chunks) {
    const web = record(record(chunk)?.['web']);
    const uri = text(web?.['uri'], 2048);
    if (!uri || !URL.canParse(uri) || new URL(uri).protocol !== 'https:')
      continue;
    if (sources.some((source) => source.uri === uri)) continue;
    sources.push({
      title: text(web?.['title'], 300) ?? new URL(uri).hostname,
      uri,
    });
    if (sources.length === MAX_SOURCES) break;
  }
  // An adjustment without web evidence is not grounded research: discard it.
  if (!sources.length) return null;

  const html = record(grounding?.['searchEntryPoint'])?.['renderedContent'];
  return {
    mode: 'WEB_SEARCH',
    adjustmentPct: parsed.adjustmentPct,
    summary: parsed.summary,
    ...withAnalysis(json),
    factors,
    sources,
    searchSuggestionsHtml:
      typeof html === 'string' && html.length <= MAX_SUGGESTIONS_HTML
        ? html
        : null,
  };
}

/**
 * Optional UC-164 market research with Gemini and Grounding with Google Search. Numbers
 * come from the local baseline; the model only returns a bounded percentage adjustment
 * with reasons and web sources. No sales figures leave ORCA.
 */
@Injectable()
export class GeminiDemandForecastProvider extends DemandForecastModel {
  constructor(private readonly config: ConfigService) {
    super();
  }

  override async predict(
    input: DemandForecastInput,
  ): Promise<DemandForecastPrediction | null> {
    const context = input.context;
    const from = context?.baseline[0]?.date;
    const to = context?.baseline.at(-1)?.date;
    if (
      !context ||
      !from ||
      !to ||
      context.baseline.length !== input.horizonDays
    ) {
      return null;
    }
    const { url, apiKey, modelId, timeoutMs } = this.readConfig();
    const body = JSON.stringify({
      contents: [
        { role: 'user', parts: [{ text: buildPrompt(context, from, to) }] },
      ],
      tools: [{ googleSearch: {} }],
      generationConfig: { temperature: 0 },
    });

    let insight: DemandMarketInsight | null;
    try {
      const response = await fetch(url.href, {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        return null;
      }
      const raw = await readResponse(response.body, RESPONSE_LIMIT_BYTES);
      if (raw === null) return null;
      insight = parseInsight(JSON.parse(raw));
    } catch (error) {
      if (
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof DOMException &&
          ['AbortError', 'TimeoutError'].includes(error.name))
      ) {
        return null;
      }
      throw error;
    }
    if (!insight) return null;
    const factor = 1 + insight.adjustmentPct / 100;
    return {
      modelVersion: `gemini/${modelId}+google-search`,
      forecast: context.baseline.map(({ date, units }) => ({
        date,
        units: Math.round(units * factor * 100) / 100,
      })),
      market: insight,
    };
  }

  private readConfig(): GeminiConfig {
    const endpoint = this.config.get<string>('DEMAND_FORECAST_ENDPOINT') ?? '';
    const apiKey = this.config.get<string>('DEMAND_FORECAST_API_KEY') ?? '';
    const modelId = this.config.get<string>('DEMAND_FORECAST_MODEL_ID') ?? '';
    const timeoutMs = Number(
      this.config.get('DEMAND_FORECAST_TIMEOUT_MS') ?? 10000,
    );
    const base = URL.canParse(endpoint) ? new URL(endpoint) : null;
    if (
      base?.protocol !== 'https:' ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !API_KEY.test(apiKey) ||
      !MODEL_ID.test(modelId) ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < 1000 ||
      timeoutMs > 30000
    ) {
      throw new Error('Invalid demand forecast provider configuration');
    }
    const url = new URL(
      `${base.pathname.replace(/\/+$/, '')}/models/${modelId}:generateContent`,
      base.origin,
    );
    return { url, apiKey, modelId, timeoutMs };
  }
}
