export interface DemandForecastPoint {
  readonly date: string;
  readonly units: number;
}

export interface DemandForecastInput {
  readonly history: readonly DemandForecastPoint[];
  readonly horizonDays: 30;
}

export interface DemandForecastPrediction {
  readonly modelVersion: string;
  readonly forecast: readonly DemandForecastPoint[];
}

export abstract class DemandForecastModel {
  abstract predict(
    input: DemandForecastInput,
  ): Promise<DemandForecastPrediction | null>;
}
