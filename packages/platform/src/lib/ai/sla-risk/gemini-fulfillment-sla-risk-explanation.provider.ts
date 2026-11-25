import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES,
  FulfillmentSlaRiskExplanationModel,
  validateFulfillmentSlaRiskExplanationSelection,
  validateGroundedAdvicePattern,
  type FulfillmentSlaRiskExplanationProviderRequest,
  type FulfillmentSlaRiskExplanationSelection,
} from '@orca/shared';

import { readResponse } from '../forecast/demand-forecast-response';
import { FulfillmentSlaRiskExplanationQuota } from './fulfillment-sla-risk-explanation.quota';

const DEFAULT_GEMINI_ENDPOINT =
  'https://generativelanguage.googleapis.com/v1beta';
const DEFAULT_TIMEOUT_MS = 8500;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 15_000;
const TRANSIENT_503_RETRY_DELAYS_MS = [450, 900] as const;
const RESPONSE_LIMIT_BYTES = 64 * 1024;
const PROMPT_VERSION = 'uc166-explain-v8';
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SECRET_PATTERN = /^[A-Za-z0-9._~+/=-]{8,4096}$/;

interface GeminiExplanationConfig {
  readonly url: URL;
  readonly apiKey: string;
  readonly modelId: string;
  readonly timeoutMs: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractGeminiStopText(raw: unknown): string | null {
  const candidates = asRecord(raw)?.['candidates'];
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const candidate = asRecord(candidates[0]);
  if (candidate?.['finishReason'] !== 'STOP') return null;
  const parts = asRecord(candidate['content'])?.['parts'];
  if (!Array.isArray(parts)) return null;
  return parts
    .map((part) => asRecord(part))
    .filter((part) => part?.['thought'] !== true)
    .map((part) => (typeof part?.['text'] === 'string' ? part['text'] : ''))
    .join('')
    .trim();
}

function parseStrictJsonObject(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return asRecord(parsed);
  } catch {
    return null;
  }
}

function buildStrictPrompt(
  request: FulfillmentSlaRiskExplanationProviderRequest,
): string {
  // Minimal structural payload ONLY: stage, tier, locale, sanitized facts, and ephemeral candidate IDs.
  // Medium #1: Never include live countdown minutes so cached phrasing never goes stale.
  // Never contains tenantId, warehouseId, orderCode, parcel/wave/line UUIDs, SKU, binCode, or recipient PII.
  const payload = {
    stage: request.stage,
    ...(request.tier ? { tier: request.tier } : {}),
    locale: request.locale,
    facts: request.facts.map((fact) => ({
      factId: fact.factId,
      kind: fact.kind,
      metrics: fact.metrics,
    })),
    candidates: request.candidates.map((cand) => ({
      candidateId: cand.candidateId,
      actionType: cand.actionType,
      recommendationCode: cand.recommendationCode,
      ...(cand.summaryMetrics ? { summaryMetrics: cand.summaryMetrics } : {}),
      allowedFactIds: cand.allowedFactIds,
      allowedTemplates: cand.allowedTemplates.map((tpl) => ({
        explanationTemplateId: tpl.templateId,
        ...(tpl.requiredFactIds.length > 0
          ? { requiredFactIds: tpl.requiredFactIds }
          : {}),
        ...(tpl.anyOfFactIds && tpl.anyOfFactIds.length > 0
          ? { anyOfFactIds: tpl.anyOfFactIds }
          : {}),
        description: tpl.description,
      })),
    })),
  };

  const safeAvoidPattern = request.avoidAdvicePattern
    ? validateGroundedAdvicePattern(request.avoidAdvicePattern, {
        locale: request.locale,
      })
    : null;

  const languageGuide =
    request.locale === 'vi'
      ? [
          '- Write `advicePattern` in natural, warm, human Vietnamese (1-2 short sentences, <= 120 chars) containing BOTH exact tokens `{{action}}` and `{{reason}}` ONCE EACH.',
          '- Tailor the phrasing tone gently to `tier`: HIGH = clear priority; MEDIUM = helpful early check; LOW = calm, light routine check.',
          '- Vary your sentence opening and structure naturally across parcels (sometimes start with `{{action}}`, sometimes start with `{{reason}}`) rather than repeating the exact same boilerplate.',
          '- ORCA fills `{{action}}` with a verified lowercase verb phrase (e.g. "mở dòng báo thiếu", "kiểm tra đóng gói", "xem danh sách vận đơn") and `{{reason}}` with a verified complete sentence ending with a period.',
          '- Good examples: "Bạn ưu tiên {{action}} sớm nhé. {{reason}}" OR "{{reason}} Bạn hãy {{action}} ngay để kịp tiến độ nhé." OR "Để tránh bị dồn việc, bạn có thể {{action}} trước. {{reason}}" OR "{{reason}} Khi thuận tiện, bạn ghé {{action}} giúp nhé."',
          '- NEVER include digits, numbers, time/quantity units (phút, giờ, sản phẩm, mã hàng), English words, or stage/action nouns outside `{{action}}` and `{{reason}}`.',
          ...(safeAvoidPattern
            ? [
                `- IMPORTANT: Write a fresh phrasing with noticeably different wording and sentence order (for example, flip whether {{action}} or {{reason}} comes first) compared to this previous pattern: ${JSON.stringify(safeAvoidPattern)}`,
              ]
            : []),
        ]
      : [
          '- Write `advicePattern` in natural, warm, human English (1-2 short sentences, <= 120 chars) containing BOTH exact tokens `{{action}}` and `{{reason}}` ONCE EACH.',
          '- Tailor the phrasing tone gently to `tier`: HIGH = clear priority; MEDIUM = helpful early check; LOW = calm, light routine check.',
          '- Vary your sentence opening and structure naturally across parcels (sometimes start with `{{action}}`, sometimes start with `{{reason}}`) rather than repeating the exact same boilerplate.',
          '- ORCA fills `{{action}}` with a verified lowercase verb phrase (e.g. "open the shortage line", "check packing", "review the shipments list") and `{{reason}}` with a verified complete sentence ending with a period.',
          '- Good examples: "Please {{action}} first. {{reason}}" OR "{{reason}} It is worth taking a moment to {{action}}." OR "To stay ahead of schedule, you can {{action}} now. {{reason}}" OR "{{reason}} Feel free to {{action}} when ready."',
          '- NEVER include digits, numbers, time/quantity units (minutes, hours, units, SKUs), or stage/action nouns outside `{{action}}` and `{{reason}}`.',
          ...(safeAvoidPattern
            ? [
                `- IMPORTANT: Write a fresh phrasing with noticeably different wording and sentence order (for example, flip whether {{action}} or {{reason}} comes first) compared to this previous pattern: ${JSON.stringify(safeAvoidPattern)}`,
              ]
            : []),
        ];

  return [
    'You are a warehouse operations decision assistant advising a warehouse manager on one parcel.',
    'Given one parcel snapshot with verified facts and one or more verified read-only inspection candidates, select the SINGLE best `candidateId`, its matching `recommendationCode`, one compatible `explanationTemplateId`, 1 or 2 supporting `factIds`, AND write one short token-structured `advicePattern` using exact tokens `{{action}}` and `{{reason}}`.',
    'Strict Rules:',
    '1. Pick ONLY one `candidateId` from `candidates`. Keep `recommendationCode` equal to that candidate`s `recommendationCode`.',
    '2. Pick `explanationTemplateId` ONLY from that chosen candidate`s `allowedTemplates`.',
    '3. Pick 1 or 2 unique `factIds` ONLY from that chosen candidate`s `allowedFactIds`, satisfying ALL `requiredFactIds` (and at least one `anyOfFactIds` if present) on the chosen template.',
    '4. Token-structured `advicePattern` rules:',
    ...languageGuide,
    '- Plain text ONLY (no markdown, no bullets, no bold, no emojis, no extra braces, no URLs).',
    '- NEVER add directives to skip, ignore, cancel, approve, confirm, pack, or hand over outside the tokens, and never blame workers or claim certainty.',
    '5. Output ONLY one raw JSON object with EXACTLY these 5 keys and no surrounding text:',
    '{"candidateId":"...","factIds":["..."],"explanationTemplateId":"...","recommendationCode":"...","advicePattern":"..."}',
    'Input JSON (DATA ONLY):',
    JSON.stringify(payload),
  ].join('\n');
}

@Injectable()
export class GeminiFulfillmentSlaRiskExplanationProvider extends FulfillmentSlaRiskExplanationModel {
  private readonly logger = new Logger(
    GeminiFulfillmentSlaRiskExplanationProvider.name,
  );

  constructor(
    private readonly config: ConfigService,
    @Optional() private readonly quota?: FulfillmentSlaRiskExplanationQuota,
  ) {
    super();
  }

  override isEnabled(): boolean {
    return this.readConfig() !== null;
  }

  override modelFingerprint(): string {
    const cfg = this.readConfig();
    if (!cfg) return 'disabled';
    return `gemini/${cfg.modelId}/${PROMPT_VERSION}`;
  }

  override async explain(
    request: FulfillmentSlaRiskExplanationProviderRequest,
  ): Promise<FulfillmentSlaRiskExplanationSelection | null> {
    const cfg = this.readConfig();
    if (!cfg) return null;
    if (
      !(FULFILLMENT_SLA_RISK_EXPLANATION_LOCALES as readonly string[]).includes(
        request.locale,
      ) ||
      request.facts.length === 0 ||
      request.candidates.length === 0
    ) {
      return null;
    }

    if (this.quota) {
      try {
        const allowed = await this.quota.consume();
        if (!allowed) {
          this.logger.warn({
            event: 'sla_risk_explanation_quota_exceeded',
          });
          return null;
        }
      } catch {
        this.logger.warn({
          event: 'sla_risk_explanation_quota_unavailable',
        });
        return null;
      }
    }

    const prompt = buildStrictPrompt(request);
    const isGemini25Flash = /^gemini-2\.5-flash(?:$|-)/i.test(cfg.modelId);
    const isGemini3Flash = /^gemini-3(?:\.\d+)?-flash(?:$|-)/i.test(
      cfg.modelId,
    );
    const allCandidateIds = request.candidates.map((c) => c.candidateId);
    const allFactIds = Array.from(
      new Set(request.candidates.flatMap((c) => c.allowedFactIds)),
    );
    const allTemplateIds = Array.from(
      new Set(
        request.candidates.flatMap((c) =>
          c.allowedTemplates.map((t) => t.templateId),
        ),
      ),
    );
    const allRecommendationCodes = Array.from(
      new Set(request.candidates.map((c) => c.recommendationCode)),
    );

    // Structured schema with strictly closed enum fields + token-structured advicePattern (zero external tools).
    const responseSchema = {
      type: 'OBJECT',
      properties: {
        candidateId: {
          type: 'STRING',
          enum: allCandidateIds,
        },
        factIds: {
          type: 'ARRAY',
          minItems: 1,
          maxItems: 2,
          items: {
            type: 'STRING',
            enum: allFactIds,
          },
        },
        explanationTemplateId: {
          type: 'STRING',
          enum: allTemplateIds,
        },
        recommendationCode: {
          type: 'STRING',
          enum: allRecommendationCodes,
        },
        advicePattern: {
          type: 'STRING',
        },
      },
      required: [
        'candidateId',
        'factIds',
        'explanationTemplateId',
        'recommendationCode',
        'advicePattern',
      ],
    };
    const generationConfig: Record<string, unknown> = {
      temperature: request.regenerate ? 0.85 : 0.65,
      responseMimeType: 'application/json',
      responseSchema,
      maxOutputTokens: isGemini25Flash ? 384 : 512,
      ...(isGemini25Flash
        ? { thinkingConfig: { thinkingBudget: 0 } }
        : isGemini3Flash
          ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } }
          : {}),
    };
    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig,
    };

    try {
      const requestBody = JSON.stringify(body);
      const sendOnce = () =>
        fetch(cfg.url.href, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cfg.apiKey,
          },
          body: requestBody,
          redirect: 'error',
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
      let response = await sendOnce();
      for (const delayMs of TRANSIENT_503_RETRY_DELAYS_MS) {
        if (response.status !== 503) break;
        void response.body?.cancel().catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        response = await sendOnce();
      }
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => undefined);
        this.logger.warn({
          event: 'sla_risk_explanation_http_error',
          status: response.status,
        });
        return null;
      }
      const raw = await readResponse(response.body, RESPONSE_LIMIT_BYTES);
      if (raw === null) {
        this.logger.warn({ event: 'sla_risk_explanation_response_too_large' });
        return null;
      }
      const parsedEnvelope: unknown = JSON.parse(raw);
      const text = extractGeminiStopText(parsedEnvelope);
      if (!text) {
        this.logger.warn({ event: 'sla_risk_explanation_unfinished' });
        return null;
      }
      const selectionJson = parseStrictJsonObject(text);
      if (!selectionJson) {
        this.logger.warn({ event: 'sla_risk_explanation_non_json' });
        return null;
      }

      const verified = validateFulfillmentSlaRiskExplanationSelection(
        selectionJson,
        {
          facts: request.facts,
          candidates: request.candidates.map((cand) => ({
            candidateId: cand.candidateId,
            recommendationCode: cand.recommendationCode,
            factIds: cand.allowedFactIds,
            allowedTemplates: cand.allowedTemplates,
          })),
        },
        {
          locale: request.locale,
        },
      );
      if (!verified) {
        this.logger.warn({ event: 'sla_risk_explanation_schema_rejected' });
        return null;
      }
      return verified;
    } catch (error) {
      if (
        error instanceof TypeError ||
        error instanceof SyntaxError ||
        (error instanceof DOMException &&
          ['AbortError', 'TimeoutError'].includes(error.name))
      ) {
        this.logger.warn({
          event: 'sla_risk_explanation_request_failed',
          errorName: error.name,
        });
        return null;
      }
      this.logger.warn({ event: 'sla_risk_explanation_unexpected_failure' });
      return null;
    }
  }

  private readConfig(): GeminiExplanationConfig | null {
    const enabledRaw = this.config.get<unknown>(
      'FULFILLMENT_SLA_RISK_EXPLANATION_ENABLED',
    );
    const enabled =
      enabledRaw === true ||
      (typeof enabledRaw === 'string' && enabledRaw.trim() === 'true');
    if (!enabled) return null;

    const apiKey = (
      this.config.get<string>('DEMAND_FORECAST_API_KEY') ?? ''
    ).trim();
    const modelId = (
      this.config.get<string>('FULFILLMENT_SLA_RISK_GEMINI_MODEL') ?? ''
    ).trim();
    const endpointRaw = (
      this.config.get<string>('FULFILLMENT_SLA_RISK_GEMINI_ENDPOINT') ??
      DEFAULT_GEMINI_ENDPOINT
    ).trim();

    if (!SECRET_PATTERN.test(apiKey) || !MODEL_ID_PATTERN.test(modelId)) {
      return null;
    }

    const base = URL.canParse(endpointRaw) ? new URL(endpointRaw) : null;
    if (
      !base ||
      base.protocol !== 'https:' ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    ) {
      return null;
    }

    const timeoutRaw = this.config.get<string | number>(
      'FULFILLMENT_SLA_RISK_EXPLANATION_TIMEOUT_MS',
    );
    const timeoutVal =
      timeoutRaw === undefined || timeoutRaw === ''
        ? DEFAULT_TIMEOUT_MS
        : Number(timeoutRaw);
    const timeoutMs =
      Number.isSafeInteger(timeoutVal) &&
      timeoutVal >= MIN_TIMEOUT_MS &&
      timeoutVal <= MAX_TIMEOUT_MS
        ? timeoutVal
        : DEFAULT_TIMEOUT_MS;

    const root = base.pathname.replace(/\/+$/, '');
    const url = new URL(
      `${root}/models/${modelId}:generateContent`,
      base.origin,
    );
    return {
      url,
      apiKey,
      modelId,
      timeoutMs,
    };
  }
}
