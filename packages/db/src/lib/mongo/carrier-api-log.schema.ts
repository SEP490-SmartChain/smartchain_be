import { Schema } from 'mongoose';

const RETENTION_SECONDS = 90 * 24 * 60 * 60;

const immutableRequiredString = {
  type: String,
  required: true,
  immutable: true,
} as const;

export const CarrierApiLogSchema = new Schema(
  {
    tenant_id: immutableRequiredString,
    carrier_id: immutableRequiredString,
    endpoint: immutableRequiredString,
    request: { type: Schema.Types.Mixed, required: true, immutable: true },
    response: { type: Schema.Types.Mixed, immutable: true },
    http_status: { type: Number, immutable: true },
    duration_ms: { type: Number, required: true, min: 0, immutable: true },
    created_at: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
  },
  {
    collection: 'carrier_api_logs',
    strict: 'throw',
    versionKey: false,
  },
);

CarrierApiLogSchema.index({ tenant_id: 1, carrier_id: 1, created_at: -1 });
CarrierApiLogSchema.index(
  { created_at: 1 },
  { expireAfterSeconds: RETENTION_SECONDS },
);
