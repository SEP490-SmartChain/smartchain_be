export interface DemandForecastPoint {
  readonly date: string;
  readonly units: number;
}

/**
 * Non-numeric context for market-research providers. Sales figures are never sent to a
 * web-search provider; the baseline stays local and is only scaled by the adjustment.
 */
export interface DemandForecastContext {
  readonly productName: string;
  readonly region: 'NORTH' | 'CENTRAL' | 'SOUTH';
  readonly baseline: readonly DemandForecastPoint[];
}

export interface DemandForecastInput {
  readonly history: readonly DemandForecastPoint[];
  readonly horizonDays: 30;
  readonly context?: DemandForecastContext;
}

export type DemandMarketImpact = 'UP' | 'DOWN' | 'NEUTRAL';

/** Grounded web research; shown only to the requesting seller with its sources. */
/** WEB_SEARCH cites real search results; KNOWLEDGE is the model's general knowledge, no sources. */
export type DemandMarketMode = 'WEB_SEARCH' | 'KNOWLEDGE';

export interface DemandMarketInsight {
  readonly mode: DemandMarketMode;
  readonly adjustmentPct: number;
  readonly summary: string;
  /** Longer explanation for the detail dialog; absent on older runs. */
  readonly analysis?: string;
  readonly factors: readonly {
    readonly text: string;
    readonly impact: DemandMarketImpact;
  }[];
  readonly sources: readonly { readonly title: string; readonly uri: string }[];
  /** Google Search Suggestions HTML that the grounding terms require to be displayed. */
  readonly searchSuggestionsHtml: string | null;
}

export interface DemandForecastPrediction {
  readonly modelVersion: string;
  readonly forecast: readonly DemandForecastPoint[];
  readonly market?: DemandMarketInsight;
}

export abstract class DemandForecastModel {
  abstract predict(
    input: DemandForecastInput,
  ): Promise<DemandForecastPrediction | null>;
}
