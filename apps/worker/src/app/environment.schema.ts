import Joi from 'joi';

/**
 * Deployed workers must fail before consuming jobs if they cannot decrypt endpoint
 * secrets. Local development may leave it empty.
 */
export const workerEnvironmentSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  DEMAND_FORECAST_ENABLED: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  // http = ORCA forecast contract; gemini = generateContent with Google Search grounding;
  // research = any model (openai-compatible or gemini) + optional web search (demo/evaluation).
  DEMAND_FORECAST_PROVIDER: Joi.string()
    .valid('http', 'gemini', 'research')
    .default('http'),
  DEMAND_FORECAST_ENDPOINT: Joi.when('DEMAND_FORECAST_ENABLED', {
    is: true,
    then: Joi.string()
      .uri({ scheme: ['https'] })
      .custom((value: string, helpers) => {
        const endpoint = new URL(value);
        return endpoint.username ||
          endpoint.password ||
          endpoint.search ||
          endpoint.hash
          ? helpers.error('any.invalid')
          : value;
      })
      .required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  DEMAND_FORECAST_API_KEY: Joi.when('DEMAND_FORECAST_ENABLED', {
    is: true,
    then: Joi.string()
      .pattern(/^[A-Za-z0-9._~+/=-]+$/)
      .max(4096)
      .required()
      .messages({ 'string.pattern.base': '{{#label}} has an invalid format' }),
    otherwise: Joi.string().allow('').optional(),
  }),
  DEMAND_FORECAST_MODEL_ID: Joi.when('DEMAND_FORECAST_ENABLED', {
    is: true,
    then: Joi.string().trim().min(1).max(128).required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  DEMAND_FORECAST_LLM_PROTOCOL: Joi.string()
    .valid('openai', 'gemini')
    .default('openai'),
  // none/empty = the model answers from general knowledge, with no cited sources.
  DEMAND_FORECAST_SEARCH_PROVIDER: Joi.string()
    .valid('none', 'tavily', 'brave', 'google')
    .allow('')
    .default('none'),
  DEMAND_FORECAST_SEARCH_API_KEY: Joi.when('DEMAND_FORECAST_SEARCH_PROVIDER', {
    is: Joi.valid('tavily', 'brave', 'google'),
    then: Joi.string()
      .pattern(/^[A-Za-z0-9._~+/=-]+$/)
      .max(4096)
      .required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  DEMAND_FORECAST_SEARCH_ENGINE_ID: Joi.when(
    'DEMAND_FORECAST_SEARCH_PROVIDER',
    {
      is: 'google',
      then: Joi.string()
        .pattern(/^[A-Za-z0-9._~+/=-]+$/)
        .max(256)
        .required(),
      otherwise: Joi.string().allow('').optional(),
    },
  ),
  DEMAND_FORECAST_SEARCH_ENDPOINT: Joi.string()
    .uri({ scheme: ['https'] })
    .allow('')
    .optional(),
  DEMAND_FORECAST_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(30000)
    .default(10000),
  FULFILLMENT_SLA_RISK_MODE: Joi.string()
    .valid('off', 'shadow', 'serve')
    .default('off'),
  FULFILLMENT_SLA_RISK_SOURCE: Joi.string()
    .valid('EMPIRICAL_DURATION', 'CALIBRATED_LOGISTIC')
    .default('EMPIRICAL_DURATION'),
  FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: Joi.string()
    .pattern(
      /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\s*,\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*)?$/i,
    )
    .allow('')
    .default(''),
  FULFILLMENT_SLA_RISK_ALL_WAREHOUSES: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  FULFILLMENT_SLA_RISK_INTERVAL_MS: Joi.number()
    .integer()
    .min(10000)
    .max(3600000)
    .default(300000),
  FULFILLMENT_SLA_RISK_TTL_SECONDS: Joi.number()
    .integer()
    .min(60)
    .max(86400)
    .default(600),
  FULFILLMENT_SLA_RISK_MAX_ACTIVE_PER_WAREHOUSE: Joi.number()
    .integer()
    .min(1)
    .max(50000)
    .default(5000),
  FULFILLMENT_SLA_RISK_RETENTION_DAYS: Joi.number()
    .integer()
    .min(1)
    .max(3650)
    .default(90),
  // Isolate missing/invalid AI artifact configuration inside FulfillmentSlaRiskService so core workers never fail to boot.
  FULFILLMENT_SLA_RISK_ARTIFACT_PATH: Joi.string()
    .allow('')
    .max(512)
    .optional(),
  FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST: Joi.string()
    .allow('')
    .max(128)
    .optional(),
  FULFILLMENT_SLA_RISK_BASELINE_PATH: Joi.string()
    .allow('')
    .max(512)
    .optional(),
  FULFILLMENT_SLA_RISK_BASELINE_DIGEST: Joi.string()
    .allow('')
    .max(128)
    .optional(),
  FULFILLMENT_SLA_RISK_RELEASE_DECISION_PATH: Joi.string()
    .allow('')
    .max(512)
    .optional(),
  FULFILLMENT_SLA_RISK_RELEASE_DECISION_DIGEST: Joi.string()
    .allow('')
    .max(128)
    .optional(),
  FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_PATH: Joi.string()
    .allow('')
    .max(512)
    .optional(),
  FULFILLMENT_SLA_RISK_BASELINE_RELEASE_DECISION_DIGEST: Joi.string()
    .allow('')
    .max(128)
    .optional(),
  SIGNNOW_API_BASE_URL: Joi.string()
    .valid('https://api.signnow.com', 'https://api-eval.signnow.com')
    .default('https://api-eval.signnow.com'),
  SIGNNOW_ACCESS_TOKEN: Joi.string().allow('').optional(),
  SIGNNOW_TEMPLATE_ID: Joi.string()
    .pattern(/^[a-f0-9]{40}$/i)
    .allow('')
    .optional(),
  SIGNNOW_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(30000)
    .default(15000),
  AUTH_WEB_ORIGIN: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:2324'),
  S3_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:9000'),
  S3_REGION: Joi.string().default('us-east-1'),
  S3_BUCKET: Joi.string().default('orca-uploads'),
  S3_ACCESS_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.string().default('orca'),
  }),
  S3_SECRET_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.string().default('orca123'),
  }),
  S3_FORCE_PATH_STYLE: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(true),
  CREDENTIAL_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().hex().length(64).required(),
    otherwise: Joi.string().hex().length(64).allow('').optional(),
  }),
}).unknown(true);
