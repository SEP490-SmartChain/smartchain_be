import { deleteModel, model } from 'mongoose';

import { AiInferenceLogSchema } from './ai-inference-log.schema';

const metadata = {
  inference_id: '0198f495-4f8d-7c30-a86d-9217e1301b30',
  phase: 'STARTED',
  outcome: 'STARTED',
  purpose: 'PACKAGING_LOT_EXPIRY',
  actor_owner_ref: '0198f495-4f8d-7c30-a86d-9217e1301b31',
  tenant_id: '0198f495-4f8d-7c30-a86d-9217e1301b32',
  warehouse_id: '0198f495-4f8d-7c30-a86d-9217e1301b33',
  source_ref_id: '0198f495-4f8d-7c30-a86d-9217e1301b34',
  source_version: '2026-10-20T01:00:00.000Z',
  model: 'claude-test-pinned',
  prompt_version: 'packaging-v1',
};
const Log = model('AiInferenceSchemaTest', AiInferenceLogSchema);

describe('AI inference log schema', () => {
  afterAll(() => deleteModel('AiInferenceSchemaTest'));
  it('accepts bounded metadata without retaining image or output', async () => {
    await expect(new Log(metadata).validate()).resolves.toBeUndefined();
    expect(AiInferenceLogSchema.get('collection')).toBe('ai_inference_logs');
    expect(AiInferenceLogSchema.indexes()).toContainEqual([
      { inference_id: 1, phase: 1 },
      expect.objectContaining({ unique: true }),
    ]);
  });
  it.each([
    'image',
    'prompt',
    'response',
    'raw_error',
    'api_key',
    'lotText',
    'expiryText',
  ])('rejects undeclared sensitive field %s', (field) => {
    expect(() => new Log({ ...metadata, [field]: 'private data' })).toThrow();
  });
  it.each([
    { input_tokens: -1 },
    { output_tokens: 1.5 },
    { duration_ms: 1_000_001 },
    { outcome: 'RAW_PROVIDER_TEXT' },
    { outcome: 'SUCCEEDED' },
    { phase: 'FINISHED', outcome: 'STARTED' },
  ])('rejects invalid metadata %j', async (override) => {
    await expect(
      new Log({ ...metadata, ...override }).validate(),
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });
});
