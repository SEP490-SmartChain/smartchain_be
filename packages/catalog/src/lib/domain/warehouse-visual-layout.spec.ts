import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SaveVisualLayoutDto } from '../dto/warehouse-visual-layout.dto';
import {
  canonicalVisualPlan,
  validateVisualPlan,
} from './warehouse-visual-layout';

const zoneId = '00000000-0000-4000-8000-000000000001';
const binId = '00000000-0000-4000-8000-000000000002';
const plan = () => ({
  schemaVersion: 1 as const,
  width: 32,
  depth: 32,
  zones: [{ zoneId, x: 0, z: 0, width: 8, depth: 8 }],
  bins: [{ binId, x: 1, z: 1 }],
});
describe('warehouse visual layout contract', () => {
  it('accepts bin positions within their actual zone', () =>
    expect(() =>
      validateVisualPlan(plan(), [{ id: binId, zoneId }]),
    ).not.toThrow());
  it.each(['outside', 'overlap', 'foreign', 'orphan', 'collision'])(
    'rejects %s geometry without changing the input',
    (kind) => {
      const value = plan();
      if (kind === 'outside') value.zones[0]!.x = 30;
      if (kind === 'overlap')
        value.zones.push({ ...value.zones[0]!, zoneId: binId });
      if (kind === 'foreign') value.bins[0]!.binId = zoneId;
      if (kind === 'orphan') value.zones = [];
      if (kind === 'collision')
        value.bins.push({ ...value.bins[0]!, binId: zoneId });
      const before = JSON.stringify(value);
      expect(() =>
        validateVisualPlan(value, [
          { id: binId, zoneId },
          ...(kind === 'collision' ? [{ id: zoneId, zoneId }] : []),
        ]),
      ).toThrow(expect.objectContaining({ code: 'WAREHOUSE.LAYOUT_INVALID' }));
      expect(JSON.stringify(value)).toBe(before);
    },
  );
  it('canonicalizes ordering for a durable retry comparison', () => {
    const a = plan();
    a.zones.push({ zoneId: binId, x: 12, z: 0, width: 8, depth: 8 });
    expect(canonicalVisualPlan(a)).toBe(
      canonicalVisualPlan({ ...a, zones: [...a.zones].reverse() }),
    );
  });
  it.each([
    { expectedRevision: 0 },
    { expectedRevision: -1, plan: plan() },
    { expectedRevision: 0, plan: { ...plan(), tenantId: zoneId } },
    {
      expectedRevision: 0,
      plan: { ...plan(), bins: [{ binId, x: 1.5, z: 1 }] },
    },
    {
      expectedRevision: 0,
      plan: { ...plan(), zones: [plan().zones[0], plan().zones[0]] },
    },
    {
      expectedRevision: 0,
      plan: {
        ...plan(),
        bins: Array.from({ length: 1001 }, () => ({ binId, x: 1, z: 1 })),
      },
    },
  ])('rejects malformed or injected commands', async (body) => {
    expect(
      await validate(plainToInstance(SaveVisualLayoutDto, body), {
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    ).not.toHaveLength(0);
  });
});
