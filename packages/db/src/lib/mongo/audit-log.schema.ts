import { Schema } from 'mongoose';

const immutableRequiredString = {
  type: String,
  required: true,
  immutable: true,
} as const;

export const AuditLogSchema = new Schema(
  {
    owner_scope: {
      type: String,
      enum: ['TENANT', 'PLATFORM'],
      default: 'TENANT',
      immutable: true,
    },
    tenant_id: {
      type: String,
      immutable: true,
      required: function (this: { owner_scope?: string }) {
        return this.owner_scope !== 'PLATFORM';
      },
      validate: {
        validator: function (
          this: { owner_scope?: string },
          value: string | null,
        ) {
          return this.owner_scope !== 'PLATFORM' || value === null;
        },
        message: 'Platform audit entries cannot have a tenant owner.',
      },
    },
    user_id: { type: String, immutable: true },
    action: immutableRequiredString,
    entity_type: immutableRequiredString,
    entity_id: immutableRequiredString,
    before: { type: Schema.Types.Mixed, immutable: true },
    after: { type: Schema.Types.Mixed, immutable: true },
    ip: { type: String, immutable: true },
    user_agent: { type: String, immutable: true },
    outbox_event_id: {
      type: String,
      immutable: true,
      sparse: true,
      unique: true,
    },
    created_at: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
  },
  {
    collection: 'audit_logs',
    strict: 'throw',
    versionKey: false,
  },
);

AuditLogSchema.index({ tenant_id: 1, created_at: -1 });
AuditLogSchema.index({
  tenant_id: 1,
  entity_type: 1,
  entity_id: 1,
  created_at: -1,
});
AuditLogSchema.index({ tenant_id: 1, user_id: 1, created_at: -1 });
