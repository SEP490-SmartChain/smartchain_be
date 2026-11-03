import type { OrcaSystemRlsContext, PrismaService } from '@orca/db';
import { DispatchRuleReader } from './dispatch-rule-reader';

describe('DispatchRuleReader.effective', () => {
  it('maps published definitions to the strict carrier snapshot shape', async () => {
    const ruleId = '0198f495-8dcf-730d-a011-87daf63a8dcc';
    const warehouseId = '0198f495-8dcf-730d-a011-87daf63a8ddd';
    const serviceId = '0198f495-8dcf-730d-a011-87daf63a8dee';
    const definition = {
      name: 'GHTK for demo warehouse',
      kind: 'CARRIER',
      warehouseId,
      exceptionTenantId: null,
      priority: 10,
      condition: { kind: 'ALL', conditions: [] },
      action: { carrierServiceId: serviceId, fallbackServiceIds: [] },
    };
    const tx = {
      routingRule: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: ruleId, publishedVersion: 3 }]),
      },
      routingRuleVersion: {
        findFirst: jest.fn().mockResolvedValue({
          snapshot: { definition },
        }),
      },
    };
    const db = {
      withOrcaContext: jest.fn((_context, callback) => callback(tx)),
    } as unknown as PrismaService;
    const context: OrcaSystemRlsContext = {
      actorScope: 'SYSTEM',
      systemJob: 'dispatch_booking',
      jobId: 'dispatch-job-1',
      tenantId: '0198f495-8dcf-730d-a011-87daf63a8dff',
      action: 'shipment.read',
    };

    const result = await new DispatchRuleReader(db).effective(
      context,
      warehouseId,
    );

    expect(result).toEqual([
      {
        id: ruleId,
        version: 3,
        kind: 'CARRIER',
        priority: 10,
        isEnabled: true,
        exceptionTenantId: null,
        condition: { kind: 'ALL', conditions: [] },
        action: { carrierServiceId: serviceId, fallbackServiceIds: [] },
      },
    ]);
    expect(tx.routingRule.findMany).toHaveBeenCalledTimes(1);
  });
});
