import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { AiInferenceLogStore } from '@orca/db';

import { AiDailyQuota } from './ai-daily-quota';
import { AiGatewayModule } from './ai-gateway.module';
import { AiGatewayService } from './ai-gateway.service';
import type { AuthorizedPackagingImage } from './ai-gateway.types';
import {
  AiProviderError,
  ClaudePackagingProvider,
} from './claude-packaging.provider';

const image: AuthorizedPackagingImage = {
  actorOwnerRef: '0198f495-4f8d-7c30-a86d-9217e1301b30',
  tenantId: '0198f495-4f8d-7c30-a86d-9217e1301b31',
  warehouseId: '0198f495-4f8d-7c30-a86d-9217e1301b32',
  sourceRefId: '0198f495-4f8d-7c30-a86d-9217e1301b33',
  sourceVersion: '2026-10-20T01:00:00.000Z',
  mediaType: 'image/png',
  bytes: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  ),
};

describe('optional AI gateway', () => {
  const consume = jest.fn();
  const append = jest.fn();
  const infer = jest.fn();
  let service: AiGatewayService;
  let module: Awaited<
    ReturnType<ReturnType<typeof Test.createTestingModule>['compile']>
  >;

  async function setup(enabled: unknown = true) {
    module = await Test.createTestingModule({ imports: [AiGatewayModule] })
      .overrideProvider(ConfigService)
      .useValue(
        new ConfigService({
          AI_ENABLED: enabled,
          AI_MODEL: 'claude-test-pinned',
        }),
      )
      .overrideProvider(AiDailyQuota)
      .useValue({ consume })
      .overrideProvider(AiInferenceLogStore)
      .useValue({ append })
      .overrideProvider(ClaudePackagingProvider)
      .useValue({ infer })
      .compile();
    service = module.get(AiGatewayService);
  }

  beforeEach(() => {
    jest.resetAllMocks();
    consume.mockResolvedValue(true);
    append.mockResolvedValue(undefined);
    infer.mockResolvedValue({
      suggestion: {
        lotText: 'LOT-SYNTHETIC',
        expiryText: '02/03/27',
        confidence: 0.8,
      },
      inputTokens: 120,
      outputTokens: 40,
    });
  });
  afterEach(async () => module?.close());

  it.each([false, 'false', undefined, 'TRUE', 1])(
    'does not touch dependencies while disabled (%s)',
    async (enabled) => {
      await setup(enabled === undefined ? null : enabled);
      await expect(service.readPackaging(image)).resolves.toEqual({
        status: 'DISABLED',
        manualEntryAvailable: true,
      });
      expect(consume).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(infer).not.toHaveBeenCalled();
    },
  );

  it('returns only a PENDING suggestion, with a durable STARTED log before the single provider call', async () => {
    await setup();
    const result = await service.readPackaging(image);
    expect(result).toMatchObject({
      status: 'PENDING',
      requiresHumanReview: true,
      model: 'claude-test-pinned',
      suggestion: { lotText: 'LOT-SYNTHETIC', expiryText: '02/03/27' },
    });
    expect(infer).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(2);
    expect(append.mock.invocationCallOrder[0]).toBeLessThan(
      infer.mock.invocationCallOrder[0] ?? 0,
    );
    expect(append.mock.calls[0]?.[0]).toMatchObject({
      phase: 'STARTED',
      outcome: 'STARTED',
      source_ref_id: image.sourceRefId,
    });
    expect(append.mock.calls[1]?.[0]).toMatchObject({
      phase: 'FINISHED',
      outcome: 'SUCCEEDED',
      input_tokens: 120,
      output_tokens: 40,
    });
    const metadata = JSON.stringify(append.mock.calls);
    expect(metadata).not.toContain('LOT-SYNTHETIC');
    expect(metadata).not.toContain('02/03/27');
    expect(metadata).not.toContain(Buffer.from(image.bytes).toString('base64'));
  });

  it('does not call the provider after the shared quota is exhausted', async () => {
    await setup();
    consume.mockResolvedValue(false);
    await expect(service.readPackaging(image)).resolves.toEqual({
      status: 'QUOTA_EXCEEDED',
      manualEntryAvailable: true,
    });
    expect(infer).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('keeps manual entry available on quota store failure without calling provider', async () => {
    await setup();
    consume.mockRejectedValue(new Error('private redis URL'));
    await expect(service.readPackaging(image)).resolves.toEqual({
      status: 'UNAVAILABLE',
      manualEntryAvailable: true,
    });
    expect(infer).not.toHaveBeenCalled();
  });

  it('fails closed before egress when the initial log cannot be persisted', async () => {
    await setup();
    append.mockRejectedValue(new Error('private mongo URL'));
    await expect(service.readPackaging(image)).resolves.toEqual({
      status: 'UNAVAILABLE',
      manualEntryAvailable: true,
    });
    expect(infer).not.toHaveBeenCalled();
  });

  it('discards the suggestion if its terminal log cannot be acknowledged', async () => {
    await setup();
    append
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('private mongo URL'));
    await expect(service.readPackaging(image)).resolves.toEqual({
      status: 'UNAVAILABLE',
      manualEntryAvailable: true,
    });
    expect(infer).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(2);
    expect(append.mock.calls[1]?.[0]).toMatchObject({ outcome: 'SUCCEEDED' });
  });

  it.each([
    'PROVIDER_TIMEOUT',
    'PROVIDER_UNAVAILABLE',
    'PROVIDER_RESPONSE_INVALID',
  ] as const)(
    'records a safe failure code for %s and does not retry',
    async (outcome) => {
      await setup();
      infer.mockRejectedValue(new AiProviderError(outcome));
      await expect(service.readPackaging(image)).resolves.toEqual({
        status: 'UNAVAILABLE',
        manualEntryAvailable: true,
      });
      expect(infer).toHaveBeenCalledTimes(1);
      expect(append.mock.calls[1]?.[0]).toMatchObject({
        phase: 'FINISHED',
        outcome,
      });
    },
  );

  it.each([
    { tenantId: 'foreign input' },
    { sourceVersion: '2026-02-30T01:00:00.000Z' },
    { sourceVersion: 'not-date' },
    { bytes: Buffer.from('<svg>bad</svg>') },
  ])(
    'rejects invalid context/image before quota or logging',
    async (override) => {
      await setup();
      await expect(
        service.readPackaging({ ...image, ...override }),
      ).rejects.toMatchObject({ code: 'PLATFORM.AI_INPUT_INVALID' });
      expect(consume).not.toHaveBeenCalled();
      expect(infer).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    },
  );

  it('isolates the image from caller mutation during dependency waits', async () => {
    await setup();
    const mutable = Uint8Array.from(image.bytes);
    const before = Uint8Array.from(mutable);
    const request = { ...image, bytes: mutable };
    consume.mockImplementation(async () => {
      mutable.fill(0);
      request.tenantId = 'must-not-enter-log';
      request.sourceVersion = 'must-not-enter-log';
      return true;
    });
    await service.readPackaging(request);
    expect(infer.mock.calls[0]?.[0].bytes).toEqual(before);
    expect(append.mock.calls[0]?.[0]).toMatchObject({
      tenant_id: image.tenantId,
      source_version: image.sourceVersion,
    });
  });
});
