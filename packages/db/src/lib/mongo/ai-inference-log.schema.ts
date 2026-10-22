import { Schema } from 'mongoose';

export const AI_INFERENCE_OUTCOMES = [
  'STARTED',
  'SUCCEEDED',
  'PROVIDER_TIMEOUT',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_RESPONSE_INVALID',
] as const;

/** Operational metadata only. Never persist images, prompts or extracted text. */
export interface AiInferenceLogRecord {
  inference_id: string;
  phase: 'STARTED' | 'FINISHED';
  outcome: (typeof AI_INFERENCE_OUTCOMES)[number];
  purpose: 'PACKAGING_LOT_EXPIRY';
  actor_owner_ref: string;
  tenant_id: string;
  warehouse_id: string;
  source_ref_id: string;
  source_version: string;
  model: string;
  prompt_version: 'packaging-v1';
  duration_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
}

const requiredString = { type: String, required: true, immutable: true };
const boundedCount = {
  type: Number,
  min: 0,
  max: 1_000_000,
  immutable: true,
  validate: Number.isSafeInteger,
};

export const AiInferenceLogSchema = new Schema(
  {
    inference_id: requiredString,
    phase: {
      ...requiredString,
      enum: ['STARTED', 'FINISHED'],
    },
    outcome: {
      ...requiredString,
      enum: AI_INFERENCE_OUTCOMES,
      validate: {
        validator: function (this: { phase?: string }, value: string) {
          return (this.phase === 'STARTED') === (value === 'STARTED');
        },
        message: 'Inference phase and outcome must agree.',
      },
    },
    purpose: { ...requiredString, enum: ['PACKAGING_LOT_EXPIRY'] },
    actor_owner_ref: requiredString,
    tenant_id: requiredString,
    warehouse_id: requiredString,
    source_ref_id: requiredString,
    source_version: { ...requiredString, maxlength: 40 },
    model: { ...requiredString, maxlength: 128 },
    prompt_version: { ...requiredString, enum: ['packaging-v1'] },
    duration_ms: boundedCount,
    input_tokens: boundedCount,
    output_tokens: boundedCount,
    created_at: {
      type: Date,
      required: true,
      immutable: true,
      default: Date.now,
    },
  },
  { collection: 'ai_inference_logs', strict: 'throw', versionKey: false },
);

AiInferenceLogSchema.index({ inference_id: 1, phase: 1 }, { unique: true });
AiInferenceLogSchema.index({ tenant_id: 1, warehouse_id: 1, created_at: -1 });
