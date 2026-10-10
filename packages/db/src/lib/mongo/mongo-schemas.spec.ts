import { deleteModel, model } from 'mongoose';

import { AuditLogSchema } from './audit-log.schema';
import { CarrierApiLogSchema } from './carrier-api-log.schema';
import { TrackingWebhookRawSchema } from './tracking-webhook-raw.schema';

const TENANT_ID = '0198f495-4f8d-7c30-a86d-9217e1301b33';
const ENTITY_ID = '0198f495-73cc-7ab3-8c8a-c5de6940f110';
const CARRIER_ID = '0198f495-8dcf-730d-a011-87daf63a8dcc';
const SHIPMENT_ID = '0198f495-a93e-7807-bb8c-4747e7025917';

describe('MongoDB schemas', () => {
  afterAll(() => {
    deleteModel('AuditLogSchemaTest');
    deleteModel('CarrierApiLogSchemaTest');
    deleteModel('TrackingWebhookRawSchemaTest');
  });

  it('validates an audit log with the documented fields', async () => {
    const AuditLogModel = model('AuditLogSchemaTest', AuditLogSchema);
    const auditLog = new AuditLogModel({
      tenant_id: TENANT_ID,
      action: 'warehouse.updated',
      entity_type: 'warehouse',
      entity_id: ENTITY_ID,
      before: { status: 'ACTIVE' },
      after: { status: 'INACTIVE' },
    });

    await expect(auditLog.validate()).resolves.toBeUndefined();
  });

  it('rejects a carrier API log with a negative duration', async () => {
    const CarrierApiLogModel = model(
      'CarrierApiLogSchemaTest',
      CarrierApiLogSchema,
    );
    const carrierApiLog = new CarrierApiLogModel({
      tenant_id: TENANT_ID,
      carrier_id: CARRIER_ID,
      endpoint: '/shipments',
      request: {},
      duration_ms: -1,
    });

    await expect(carrierApiLog.validate()).rejects.toMatchObject({
      name: 'ValidationError',
    });
  });

  it('retains carrier API logs for 90 days', () => {
    const ttlIndex = CarrierApiLogSchema.indexes().find(
      ([fields]) => fields.created_at === 1,
    );

    expect(ttlIndex?.[1]).toMatchObject({ expireAfterSeconds: 7_776_000 });
  });

  it('requires tracking webhook signature validation result', async () => {
    const TrackingWebhookRawModel = model(
      'TrackingWebhookRawSchemaTest',
      TrackingWebhookRawSchema,
    );
    const webhook = new TrackingWebhookRawModel({
      tenant_id: TENANT_ID,
      carrier_id: CARRIER_ID,
      shipment_id: SHIPMENT_ID,
      headers: {},
      body: {},
    });

    await expect(webhook.validate()).rejects.toMatchObject({
      name: 'ValidationError',
    });
  });
  it('allows platform audit with null seller and rejects platform audit with a seller', async () => {
    const AuditModel = model('AuditLogSchemaTest', AuditLogSchema);
    const data = {
      owner_scope: 'PLATFORM',
      tenant_id: null,
      action: 'IAM_STAFF_WAREHOUSES_ASSIGNED',
      entity_type: 'platform_user',
      entity_id: ENTITY_ID,
    };
    await expect(new AuditModel(data).validate()).resolves.toBeUndefined();
    await expect(
      new AuditModel({ ...data, tenant_id: TENANT_ID }).validate(),
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });
});
