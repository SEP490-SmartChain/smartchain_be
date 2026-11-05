import { sanitizeOperationsJob } from './operations-queue';

const id = '00000000-0000-4000-8000-000000000001';
describe('Operations queue privacy boundary', () => {
  it('retains validated queue completion time without exposing the raw job', () => {
    const item = Reflect.apply(sanitizeOperationsJob, undefined, [
      'q.order.allocate',
      'job',
      'FAILED',
      JSON.stringify({ tenantId: id, orderId: id }),
      '1793653200000',
    ]);
    expect(item).toMatchObject({
      finishedAt: new Date(1793653200000).toISOString(),
    });
    for (const time of ['invalid', '-1', 'Infinity', '999999999999999999']) {
      expect(
        Reflect.apply(sanitizeOperationsJob, undefined, [
          'q.order.allocate',
          'job',
          'FAILED',
          JSON.stringify({ tenantId: id, orderId: id }),
          time,
        ]),
      ).not.toHaveProperty('finishedAt');
    }
  });
  it('projects only validated business references and a stable opaque job reference', () => {
    const first = sanitizeOperationsJob(
      'q.order.allocate',
      'private@example.test',
      'FAILED',
      JSON.stringify({
        tenantId: id,
        orderId: id,
        token: 'private-token',
        recipient: 'private-name',
        amount: '999999',
      }),
    );
    expect(first).toEqual({
      kind: 'ALLOCATE',
      state: 'FAILED',
      sourceId: id,
      tenantId: id,
      fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(first)).not.toMatch(/private|999999/);
    expect(
      sanitizeOperationsJob(
        'q.order.allocate',
        'private@example.test',
        'COMPLETED',
      ).fingerprint,
    ).toBe(first.fingerprint);
  });
  it('keeps unknown queues opaque even when their data resembles a supported operation', () => {
    const item = sanitizeOperationsJob(
      'unknown-private-queue',
      'private-job',
      'DLQ',
      JSON.stringify({ tenantId: id, orderId: id }),
    );
    expect(item.kind).toBe('OTHER');
    expect(item).not.toHaveProperty('sourceId');
    expect(JSON.stringify(item)).not.toContain('private');
  });
  it.each([
    '{"orderId":"not-a-uuid"}',
    '{bad json',
    '[]',
    'null',
    'x'.repeat(65537),
  ])('does not accept unvalidated source metadata', (input) => {
    expect(
      sanitizeOperationsJob('q.order.normalize', '1', 'FAILED', input),
    ).not.toHaveProperty('sourceId');
  });
});
