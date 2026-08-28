import { Schema } from 'mongoose';

const immutableRequiredString = {
  type: String,
  required: true,
  immutable: true,
} as const;

export const TrackingWebhookRawSchema = new Schema(
  {
    tenant_id: immutableRequiredString,
    carrier_id: immutableRequiredString,
    shipment_id: immutableRequiredString,
    headers: { type: Schema.Types.Mixed, required: true, immutable: true },
    body: { type: Schema.Types.Mixed, required: true, immutable: true },
    signature_valid: { type: Boolean, required: true, immutable: true },
    received_at: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
  },
  {
    collection: 'tracking_webhook_raw',
    strict: 'throw',
    versionKey: false,
  },
);

TrackingWebhookRawSchema.index({
  tenant_id: 1,
  shipment_id: 1,
  received_at: -1,
});
TrackingWebhookRawSchema.index({
  tenant_id: 1,
  carrier_id: 1,
  received_at: -1,
});
