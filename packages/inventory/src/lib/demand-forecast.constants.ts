export const DEMAND_FORECAST_QUEUE = 'q.ai.demand-forecast';
export const DEMAND_FORECAST_JOB = 'predict-demand';
/** SKU/region combinations a seller may forecast per Vietnam business day. */
export const DEMAND_FORECAST_DAILY_LIMIT = 20;
/** Model calls allowed for one combination per day, including retries. */
export const DEMAND_FORECAST_MAX_ATTEMPTS = 3;
