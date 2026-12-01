import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type { Shipment } from '@prisma/client';
import type { DispatchCarrierDirectory } from '@orca/catalog';
import { ApplicationError, ShipmentLabelStorage } from '@orca/shared';
import { DispatchService } from './dispatch.service';
import type { CarrierPricingService } from './carrier-pricing.service';
import type {
  DispatchRepository,
  DispatchLease,
} from '../repositories/dispatch.repository';
import type { RedisCarrierBreaker } from '../adapters/redis-carrier-breaker';
import type { CarrierBookingClient } from '../ports/carrier-booking.client';
import type { DispatchSnapshot } from '../domain/dispatch-snapshot';
import { AUTO_COD_CANDIDATE_REJECTED } from '../domain/auto-cod-quote';
import type { FreightMarkupReader } from '../seller-freight/runtime/freight-markup.reader';
const id = '00005000-0000-4000-8000-000000000001';
const ghN = {
  accountId: id,
  carrierId: id,
  serviceId: id,
  carrierCode: 'GHN',
  serviceCode: '2',
  purchaseVnd: '20000',
  chargeableWeightG: 560,
  rateCardId: null,
  rateCardVersion: null,
};

function autoSnapshot(expiresAt: Date): DispatchSnapshot {
  return {
    version: 3,
    environment: 'SANDBOX',
    candidates: [ghN],
    codVnd: '140000',
    packingVersion: 1,
    declaredValueVnd: '200000',
    sellerFeeVnd: '20000',
    contractId: id,
    freightTariffId: id,
    freightLineId: null,
    ruleId: null,
    ruleVersion: null,
    autoCodFreeze: {
      goodsDueVnd: '120000',
      quotedFeeVnd: '20000',
      finalCodVnd: '140000',
      orderVersion: 1,
      packingVersion: 1,
      carrierAccountId: id,
      carrierId: id,
      serviceId: id,
      quotedAt: new Date(expiresAt.getTime() - 120_000).toISOString(),
      expiresAt: expiresAt.toISOString(),
    },
  };
}

function harness(
  state: 'UNKNOWN' | 'CONFIRMED' | 'INTENT' = 'UNKNOWN',
  snapshot?: DispatchSnapshot,
  markup?: Pick<FreightMarkupReader, 'forDispatch'>,
) {
  const job = { tenantId: id, packageId: id };
  const lease: DispatchLease = {
    token: id,
    recover: state === 'UNKNOWN',
    shipment: {
      id,
      tenantId: id,
      packingRecordId: id,
      warehouseId: id,
      fulfillmentOrderId: id,
      bookingRef: `orca-${id}`,
      candidateIndex: 0,
      bookingState: state,
      trackingNumber: state === 'CONFIRMED' ? 'TEST123' : null,
      labelRetryCount: 0,
    } as unknown as Shipment,
    snapshot:
      snapshot ??
      ({
        environment: 'SANDBOX',
        candidates: [{ accountId: id, carrierId: id }],
      } as unknown as DispatchSnapshot),
  };
  const repository = {
    existing: jest.fn().mockResolvedValue(lease.shipment),
    claim: jest.fn().mockResolvedValue(lease),
    context: jest.fn().mockReturnValue({}),
    defer: jest.fn(),
    deferLabel: jest.fn(),
    confirm: jest.fn(),
    labelSaved: jest.fn(),
    absent: jest.fn(),
    failure: jest.fn(),
    requested: jest.fn(),
    loadPacked: jest.fn(),
    createIntent: jest.fn(),
    originalCarrierAccountId: jest.fn().mockResolvedValue(null),
    rejectedAutoCandidates: jest.fn().mockResolvedValue(new Set()),
    packedReviewTerms: jest.fn(),
    stagePackedReview: jest.fn(),
    refreshManualDispatch: jest.fn(),
    replaceAutoIntent: jest.fn(),
    deferAutoReprice: jest.fn(),
    hasCancelIntent: jest.fn().mockResolvedValue(false),
    claimCancel: jest.fn().mockResolvedValue({ lease, attemptId: 'attempt-1' }),
    cancelStillEligible: jest.fn().mockResolvedValue(true),
    cancelConfirmed: jest.fn(),
    cancelUnknown: jest.fn(),
    cancelRefused: jest.fn(),
  };
  const directory = {
    address: jest.fn().mockResolvedValue({
      province: 'Hồ Chí Minh',
      ward: 'Phường Sài Gòn',
      newAddress: true,
    }),
    resolve: jest.fn().mockResolvedValue({
      carrier: 'GHN',
      environment: 'SANDBOX',
      baseUrl: 'https://test.invalid',
      apiToken: 'test-only',
    }),
  };
  const client = {
    resolve: jest.fn(),
    create: jest.fn(),
    cancel: jest.fn(),
    label: jest.fn().mockResolvedValue(Buffer.from('%PDF-test')),
  };
  const breaker = {
    acquire: jest.fn().mockResolvedValue({ allowed: false, state: 'OPEN' }),
    report: jest.fn(),
  };
  const labels = { put: jest.fn(), get: jest.fn() };
  const pricing = { price: jest.fn() };
  const service = new DispatchService(
    repository as unknown as DispatchRepository,
    new ConfigService({ CARRIER_ENVIRONMENT: 'SANDBOX' }),
    directory as unknown as DispatchCarrierDirectory,
    pricing as unknown as CarrierPricingService,
    breaker as unknown as RedisCarrierBreaker,
    client as unknown as CarrierBookingClient,
    labels as ShipmentLabelStorage,
    undefined,
    markup,
  );
  return { job, lease, repository, client, labels, service, breaker, pricing };
}
describe('Dispatch crash recovery orchestration', () => {
  it('unresolved lookup holds active booking without create, fallback or label', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'UNRESOLVED',
      reason: 'LOOKUP_UNAVAILABLE',
    });
    await h.service.process(h.job);
    expect(h.repository.defer).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'LOOKUP_UNAVAILABLE',
      true,
      expect.any(Number),
    );
    const delayMs = h.repository.defer.mock.calls[0]?.[4] as number;
    expect(delayMs).toBeGreaterThanOrEqual(8000);
    expect(delayMs).toBeLessThan(9600);
    expect(h.client.create).not.toHaveBeenCalled();
    expect(h.repository.failure).not.toHaveBeenCalled();
    expect(h.labels.put).not.toHaveBeenCalled();
  });
  it('lookup FOUND adopts the same booking and privately persists its label', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'FOUND',
      trackingNumber: 'TEST123',
    });
    await h.service.process(h.job);
    expect(h.repository.confirm).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'TEST123',
      undefined,
      undefined,
    );
    expect(h.labels.put).toHaveBeenCalledWith(
      `shipment-labels/${id}/${id}.pdf`,
      Buffer.from('%PDF-test'),
    );
    expect(h.repository.labelSaved).toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });
  it('label storage failure after confirmation never regresses to UNKNOWN', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'FOUND',
      trackingNumber: 'TEST123',
    });
    h.labels.put.mockRejectedValue(new Error('test fault'));
    await h.service.process(h.job);
    expect(h.repository.deferLabel).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'DISPATCH.DEPENDENCY_FAILURE',
      expect.any(Number),
    );
    expect(h.repository.defer).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
    expect(h.repository.failure).not.toHaveBeenCalled();
  });
  it('verified absence releases only uncertainty and schedules the same reference later', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'ABSENT',
      evidenceCode: 'TEST_VERIFIED_ABSENT',
    });
    await h.service.process(h.job);
    expect(h.repository.absent).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'TEST_VERIFIED_ABSENT',
    );
    expect(h.client.create).not.toHaveBeenCalled();
  });
  it('confirmed booking retries only label retrieval', async () => {
    const h = harness('CONFIRMED');
    await h.service.process(h.job);
    expect(h.client.label).toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
    expect(h.client.resolve).not.toHaveBeenCalled();
  });
  it('open breaker advances an unrequested candidate without HTTP create', async () => {
    const h = harness('INTENT');
    await h.service.process(h.job);
    expect(h.repository.failure).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'DISPATCH.CIRCUIT_OPEN',
      null,
    );
    expect(h.client.create).not.toHaveBeenCalled();
  });
});

describe('Excel carrier-quoted parcel COD', () => {
  function packed() {
    const decimal = (value: string) => ({ toFixed: () => value });
    return {
      codVnd: '120000',
      declaredValueVnd: '200000',
      isAutoCod: true,
      returnCase: null,
      contract: { id, freightTariffVersionId: id },
      packing: {
        version: 1,
        warehouseId: id,
        actualWeightG: 560,
        actualLengthCm: decimal('12'),
        actualWidthCm: decimal('24'),
        actualHeightCm: decimal('8'),
        orcaFulfillmentOrder: {
          items: [{ qty: 2 }],
          parentOrder: {
            version: 1,
            toWardCode: '26734',
            toProvinceCode: '79',
            recipientName: 'Test Buyer',
            recipientPhone: '0900000001',
            recipientAddress: 'Test destination',
          },
        },
        orcaWarehouse: {
          wardCode: '26731',
          provinceCode: '79',
          contactName: 'Test Warehouse',
          contactPhone: '0900000002',
          address: 'Test origin',
        },
      },
    };
  }

  function manual() {
    const h = harness('INTENT', undefined, {
      forDispatch: async () => ({ markupVnd: '5000', version: 1 }),
    });
    const input = packed();
    Object.assign(input.packing.orcaFulfillmentOrder.parentOrder, {
      dispatchMode: 'SELLER_REVIEW',
      kind: 'SALES',
    });
    h.repository.existing.mockResolvedValue(null);
    h.repository.loadPacked.mockResolvedValue(input);
    h.repository.packedReviewTerms.mockResolvedValue({
      deliveryTier: 'BALANCED',
      estimated: { carrierId: id, serviceId: id, amountVnd: '25000' },
      approved: null,
    });
    return h;
  }

  it.each([
    ['18000', '23000', '143000'],
    ['23000', '28000', '148000'],
  ])(
    'holds a measured %s carrier quote for approval at %s with buyer COD %s',
    async (purchaseVnd, saleVnd, codVnd) => {
      const h = manual();
      h.pricing.price.mockResolvedValue({
        candidates: [{ ...ghN, purchaseVnd }],
        evidence: {},
        ruleId: null,
        ruleVersion: null,
      });
      await expect(h.service.prepare(h.job)).rejects.toMatchObject({
        code: 'DISPATCH.SELLER_REVIEW_REQUIRED',
      });
      expect(h.repository.stagePackedReview).toHaveBeenCalledWith(
        h.job,
        1,
        1,
        'PRICE_CHANGED',
        [
          expect.objectContaining({
            serviceId: id,
            amountVnd: saleVnd,
            codVnd,
          }),
        ],
        expect.any(Date),
      );
      expect(h.repository.createIntent).not.toHaveBeenCalled();
      expect(h.client.create).not.toHaveBeenCalled();
    },
  );

  it('freezes the exact approved parcel while another parcel can independently require approval', async () => {
    const h = manual();
    h.pricing.price.mockResolvedValue({
      candidates: [ghN],
      evidence: {},
      ruleId: null,
      ruleVersion: null,
    });
    await h.service.prepare(h.job);
    expect(h.repository.stagePackedReview).not.toHaveBeenCalled();
    expect(h.repository.createIntent).toHaveBeenCalledWith(
      h.job,
      expect.objectContaining({
        sellerFeeVnd: '25000',
        codVnd: '145000',
        candidates: [ghN],
      }),
      expect.any(Object),
    );
  });

  it('offers a different service at the same price when the selected service refuses the parcel', async () => {
    const h = manual();
    const serviceId = '00005000-0000-4000-8000-000000000002';
    h.repository.stagePackedReview.mockResolvedValue(true);
    h.pricing.price.mockImplementation(
      async (request: { serviceId?: string; ignoreRuleFilter?: boolean }) => {
        if (request.serviceId === id) {
          throw new ApplicationError({
            category: 'BUSINESS_RULE',
            code: 'DISPATCH.NO_API_QUOTE',
            message: 'Not eligible',
          });
        }
        return {
          candidates: [{ ...ghN, serviceId }],
          evidence: {},
          ruleId: null,
          ruleVersion: null,
        };
      },
    );
    const before = Date.now();
    await expect(h.service.prepare(h.job)).rejects.toMatchObject({
      code: 'DISPATCH.SELLER_REVIEW_REQUIRED',
    });
    expect(h.pricing.price).toHaveBeenCalledWith(
      expect.objectContaining({ ignoreRuleFilter: true }),
    );
    const expiry = h.repository.stagePackedReview.mock.calls[0]?.[5] as Date;
    expect(expiry.getTime() - before).toBeGreaterThanOrEqual(5 * 60 * 1000);
    expect(h.repository.stagePackedReview).toHaveBeenCalledWith(
      h.job,
      1,
      1,
      'SERVICE_UNAVAILABLE',
      [expect.objectContaining({ serviceId, amountVnd: '25000' })],
      expect.any(Date),
    );
    expect(h.repository.createIntent).not.toHaveBeenCalled();
  });

  it('prepares the packed service Seller approved even when the original service is available', async () => {
    const h = manual();
    const serviceId = '00005000-0000-4000-8000-000000000002';
    h.repository.packedReviewTerms.mockResolvedValue({
      deliveryTier: 'BALANCED',
      estimated: { carrierId: id, serviceId: id, amountVnd: '25000' },
      approved: { carrierId: id, serviceId, amountVnd: '25000' },
    });
    h.pricing.price.mockResolvedValue({
      candidates: [{ ...ghN, serviceId }],
      evidence: {},
      ruleId: null,
      ruleVersion: null,
    });
    await h.service.prepare(h.job);
    expect(h.pricing.price.mock.calls).toEqual([
      [expect.objectContaining({ serviceId, codVnd: '120000' })],
      [expect.objectContaining({ serviceId, codVnd: '145000' })],
    ]);
    expect(h.repository.stagePackedReview).not.toHaveBeenCalled();
    expect(h.repository.createIntent).toHaveBeenCalledWith(
      h.job,
      expect.objectContaining({
        candidates: [expect.objectContaining({ serviceId })],
      }),
      expect.any(Object),
    );
  });

  it('retries a temporary price failure without asking Seller to switch service', async () => {
    const h = manual();
    h.pricing.price.mockRejectedValue(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'DISPATCH.QUOTE_UNAVAILABLE',
        message: 'Carrier quote temporarily unavailable.',
        retryable: true,
      }),
    );
    await expect(h.service.prepare(h.job)).rejects.toMatchObject({
      code: 'DISPATCH.AUTO_COD_QUOTE_UNAVAILABLE',
    });
    expect(h.repository.stagePackedReview).not.toHaveBeenCalled();
    expect(h.repository.createIntent).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });

  it('sends an expired manual intent for requoting before calling the carrier', async () => {
    const frozen = autoSnapshot(new Date(Date.now() + 60_000));
    const { autoCodFreeze: _, ...snapshot } = frozen;
    const h = harness('INTENT', {
      ...snapshot,
      version: 2,
      manualQuoteExpiresAt: new Date(Date.now() - 1_000).toISOString(),
    });
    h.repository.refreshManualDispatch.mockResolvedValue(true);
    await h.service.process(h.job);
    expect(h.repository.refreshManualDispatch).toHaveBeenCalledWith(
      h.job,
      h.lease,
    );
    expect(h.repository.requested).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'backs off a manual intent when the carrier circuit is temporarily open (buyer COD by quote: %s)',
    async (autoCod) => {
      const frozen = autoSnapshot(new Date(Date.now() + 60_000));
      const { autoCodFreeze: _, ...snapshot } = frozen;
      const h = harness('INTENT', {
        ...(autoCod ? frozen : { ...snapshot, version: 2 }),
        manualQuoteExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
      if (autoCod) h.repository.loadPacked.mockResolvedValue(packed());
      await h.service.process(h.job);
      expect(h.repository.failure).toHaveBeenCalledWith(
        h.job,
        h.lease,
        'DISPATCH.CIRCUIT_OPEN',
        30_000,
      );
      expect(h.client.create).not.toHaveBeenCalled();
    },
  );

  it('rechecks the fee using actual packing and persists the resulting COD without creating a waybill', async () => {
    const h = harness('INTENT');
    h.repository.existing.mockResolvedValue(null);
    h.repository.loadPacked.mockResolvedValue(packed());
    h.pricing.price.mockResolvedValue({
      candidates: [ghN],
      evidence: { source: 'TEST' },
      ruleId: null,
      ruleVersion: null,
    });

    await h.service.prepare(h.job);

    expect(h.pricing.price.mock.calls.map(([input]) => input)).toEqual([
      expect.objectContaining({
        weightG: 560,
        lengthCm: 12,
        widthCm: 24,
        heightCm: 8,
        codVnd: '120000',
      }),
      expect.objectContaining({
        weightG: 560,
        lengthCm: 12,
        widthCm: 24,
        heightCm: 8,
        codVnd: '140000',
      }),
    ]);
    expect(h.repository.createIntent).toHaveBeenCalledWith(
      h.job,
      expect.objectContaining({ version: 3, codVnd: '140000' }),
      expect.objectContaining({
        packed: {
          weightG: 560,
          lengthCm: 12,
          widthCm: 24,
          heightCm: 8,
          itemCount: 2,
        },
        quotedCodVnd: '140000',
      }),
    );
    expect(h.client.create).not.toHaveBeenCalled();
  });

  it('sends the frozen COD after the attempt gate, and passes a different carrier charge to confirmation', async () => {
    const h = harness('INTENT', autoSnapshot(new Date(Date.now() + 60_000)));
    h.repository.loadPacked.mockResolvedValue(packed());
    h.repository.requested.mockResolvedValue('attempt-1');
    h.breaker.acquire.mockResolvedValue({ allowed: true, state: 'CLOSED' });
    h.client.create.mockResolvedValue({
      trackingNumber: 'TEST123',
      chargedFeeVnd: '23000',
    });

    await h.service.process(h.job);

    expect(h.client.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ codVnd: '140000', reference: `orca-${id}` }),
    );
    expect(h.repository.requested.mock.invocationCallOrder[0]).toBeLessThan(
      h.client.create.mock.invocationCallOrder[0] ?? 0,
    );
    expect(h.repository.confirm).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'TEST123',
      'attempt-1',
      '23000',
    );
  });

  it('does not call create when the transaction gate is waiting for seller approval', async () => {
    const h = harness('INTENT', autoSnapshot(new Date(Date.now() + 60_000)));
    h.repository.loadPacked.mockResolvedValue(packed());
    h.repository.requested.mockResolvedValue(null);
    h.breaker.acquire.mockResolvedValue({ allowed: true, state: 'CLOSED' });

    await h.service.process(h.job);

    expect(h.repository.requested).toHaveBeenCalledTimes(1);
    expect(h.client.create).not.toHaveBeenCalled();
  });

  it('refreshes fallback freight and COD before creating another carrier request', async () => {
    const h = harness('INTENT', autoSnapshot(new Date(Date.now() + 60_000)));
    h.lease.shipment.failureCode = AUTO_COD_CANDIDATE_REJECTED;
    h.repository.loadPacked.mockResolvedValue(packed());
    h.repository.rejectedAutoCandidates.mockResolvedValue(
      new Set([`${id}:${id}`]),
    );
    const next = {
      ...ghN,
      serviceId: '00005000-0000-4000-8000-000000000002',
      purchaseVnd: '28000',
    };
    h.pricing.price.mockResolvedValue({
      candidates: [ghN, next],
      evidence: {},
      ruleId: null,
      ruleVersion: null,
    });

    await h.service.process(h.job);

    expect(h.pricing.price).toHaveBeenLastCalledWith(
      expect.objectContaining({ codVnd: '148000' }),
    );
    expect(h.repository.replaceAutoIntent).toHaveBeenCalledWith(
      h.job,
      h.lease,
      expect.objectContaining({ codVnd: '148000', candidates: [next] }),
      expect.anything(),
    );
    expect(h.client.create).not.toHaveBeenCalled();
  });

  it('uses the old reference when an expired sent intent recovers an existing waybill', async () => {
    const h = harness('UNKNOWN', autoSnapshot(new Date(Date.now() - 1)));
    h.client.resolve.mockResolvedValue({
      kind: 'FOUND',
      trackingNumber: 'TEST123',
    });

    await h.service.process(h.job);

    expect(h.client.resolve).toHaveBeenCalledWith(
      expect.anything(),
      `orca-${id}`,
    );
    expect(h.repository.confirm).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'TEST123',
      undefined,
      undefined,
    );
    expect(h.pricing.price).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });
});

describe('Dispatch cancellation orchestration', () => {
  const uncertain = new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
    message: 'uncertain',
  });
  const handover = new ApplicationError({
    category: 'CONFLICT',
    code: 'DISPATCH.CANCELLATION_HANDOVER_STARTED',
    message: 'handover',
  });

  it('cancels by stable reference and only then marks the booking CANCELLED', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockResolvedValue(undefined);

    await expect(h.service.cancel(h.job)).resolves.toBe('CANCELLED');

    expect(h.client.cancel).toHaveBeenCalledWith(
      expect.anything(),
      'TEST123',
      `orca-${id}`,
    );
    expect(h.repository.cancelConfirmed).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'attempt-1',
    );
    expect(h.repository.cancelUnknown).not.toHaveBeenCalled();
  });

  it('keeps the booking active as CANCEL_UNKNOWN when the carrier outcome is uncertain', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockRejectedValue(uncertain);

    await expect(h.service.cancel(h.job)).resolves.toBe('UNKNOWN');

    expect(h.repository.cancelUnknown).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'attempt-1',
      'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
      30000,
    );
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
  });

  it('treats an unclassified transport error as uncertain, never as cancelled', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockRejectedValue(new Error('socket hang up'));

    await expect(h.service.cancel(h.job)).resolves.toBe('UNKNOWN');

    expect(h.repository.cancelUnknown).toHaveBeenCalled();
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
  });

  it('refuses without reversal when the carrier already started handover', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockRejectedValue(handover);

    await expect(h.service.cancel(h.job)).resolves.toBe('REFUSED');

    expect(h.repository.cancelRefused).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'attempt-1',
      'DISPATCH.CANCELLATION_HANDOVER_STARTED',
    );
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
  });

  it('skips without any carrier call when no cancellable booking can be claimed', async () => {
    const h = harness('CONFIRMED');
    h.repository.claimCancel.mockResolvedValue(null);

    await expect(h.service.cancel(h.job)).resolves.toBe('SKIPPED');

    expect(h.client.cancel).not.toHaveBeenCalled();
  });

  it('skips and never calls the carrier when the return arrived after the cancel request', async () => {
    const h = harness('CONFIRMED');
    h.repository.cancelStillEligible.mockResolvedValue(false);

    await expect(h.service.cancel(h.job)).resolves.toBe('SKIPPED');

    expect(h.client.cancel).not.toHaveBeenCalled();
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
    expect(h.repository.cancelUnknown).not.toHaveBeenCalled();
    expect(h.repository.cancelRefused).not.toHaveBeenCalled();
  });
});

describe('Dispatch job routing for operator cancellation', () => {
  it('routes a package with a cancel intent to cancellation, never to booking', async () => {
    const h = harness('CONFIRMED');
    h.repository.hasCancelIntent.mockResolvedValue(true);
    h.client.cancel.mockResolvedValue(undefined);

    await h.service.process(h.job);

    expect(h.client.cancel).toHaveBeenCalled();
    expect(h.repository.cancelConfirmed).toHaveBeenCalled();
    expect(h.repository.claim).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });
});
