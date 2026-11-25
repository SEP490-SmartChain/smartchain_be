import { createHash, createHmac } from 'node:crypto';

import {
  ConflictException,
  BadRequestException,
  Injectable,
  NotFoundException,
  RequestTimeoutException,
  ServiceUnavailableException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import axios from 'axios';

import {
  MockProfileDto,
  type MockShipmentDto,
  type MockQuoteDto,
  type MockLookupDto,
} from './mock3pl.dto';
import { chooseScenario, scenarioSteps, scenarioMix } from './mock-scenarios';
import { priceMockParcel } from './mock-pricing';
import {
  Mock3plStore,
  type MockCallback,
  type MockShipment,
} from './mock3pl.store';

export function mockSample(seed: number, reference: string): number {
  return (
    parseInt(
      createHash('sha256')
        .update(`${seed}:${reference}`)
        .digest('hex')
        .slice(0, 8),
      16,
    ) / 0x100000000
  );
}
export function callbackSignature(
  secret: string,
  timestamp: string,
  body: string,
): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');
}
@Injectable()
export class Mock3plService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private processing = false;
  constructor(private readonly store: Mock3plStore) {}
  onModuleInit() {
    this.timer = setInterval(() => {
      void this.deliver().catch(() => undefined);
    }, 500);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  async profile(scenario: string, carrier: string): Promise<MockProfileDto> {
    const raw = await this.store.profile(scenario, carrier);
    return Object.assign(
      new MockProfileDto(),
      raw ? (JSON.parse(raw) as Partial<MockProfileDto>) : {},
    );
  }
  private async fault(scenario: string, carrier: string, operation: string) {
    const profile = await this.profile(scenario, carrier);
    const sequence = await this.store.sequence(scenario, carrier, operation);
    const sample = mockSample(
      profile.seed,
      `${carrier}:${operation}:${sequence}`,
    );
    if (sample < profile.errorRate)
      throw new ServiceUnavailableException('MOCK_CARRIER_REJECTED');
    const timeout = sample < profile.errorRate + profile.timeoutRate;
    if (timeout && profile.timeoutStage === 'BEFORE_COMMIT')
      await this.timeout(profile.timeoutMs);
    return { profile, timeout };
  }
  private async timeout(ms: number): Promise<never> {
    await new Promise((resolve) => setTimeout(resolve, ms));
    throw new RequestTimeoutException('MOCK_UNCERTAIN_OUTCOME_LOOKUP_REQUIRED');
  }
  async quote(
    carrier: string,
    input: MockQuoteDto,
  ): Promise<
    ReturnType<typeof priceMockParcel> & { readonly deliveryDays: number }
  > {
    const { profile, timeout } = await this.fault(
      input.scenarioId,
      carrier,
      'quote',
    );
    const priced = priceMockParcel(input, profile);
    if (profile.latencyMs)
      await new Promise((resolve) => setTimeout(resolve, profile.latencyMs));
    if (timeout) await this.timeout(profile.timeoutMs);
    return {
      ...priced,
      deliveryDays:
        priced.route === 'SAME_PROVINCE'
          ? 1
          : priced.route === 'INTRA_REGION'
            ? 2
            : 3,
    };
  }
  async create(carrier: string, input: MockShipmentDto) {
    if (
      [input.lengthCm, input.widthCm, input.heightCm].some(
        (d) => Number(d) <= 0,
      )
    )
      throw new BadRequestException('INVALID_DIMENSIONS');
    const { profile, timeout } = await this.fault(
      input.scenarioId,
      carrier,
      'create',
    );
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          input.weightGram,
          input.lengthCm,
          input.widthCm,
          input.heightCm,
          input.codVnd,
          ...(input.scenarioCode ? [input.scenarioCode] : []),
          ...(input.originProvince !== undefined ||
          input.destinationProvince !== undefined
            ? [input.originProvince ?? '', input.destinationProvince ?? '']
            : []),
        ]),
      )
      .digest('hex');
    const shipmentKey = this.store.shipmentKey(
      carrier,
      input.accountRef,
      input.packageRef,
    );
    const waybill = `${carrier}-${createHash('sha256').update(`${input.scenarioId}:${shipmentKey}`).digest('hex').slice(0, 20)}`;
    const now = Date.now();
    const record: MockShipment = {
      carrierCode: carrier,
      scenarioId: input.scenarioId,
      accountRef: input.accountRef,
      packageRef: input.packageRef,
      waybill,
      fingerprint,
      codVnd: input.codVnd,
      returnFeeVnd: profile.returnFeeVnd,
      shippingFeeVnd: priceMockParcel(input, profile).chargedFeeVnd,
      tariff: {
        includedWeightG: profile.includedWeightG,
        weightStepG: profile.weightStepG,
        additionalWeightFeeVnd: profile.additionalWeightFeeVnd,
        addressChangeFeeVnd: profile.addressChangeFeeVnd,
      },
      volumetricWeightG: priceMockParcel({ ...input, weightGram: 1 }, profile)
        .chargeableWeightG,
      weightGram: input.weightGram,
      chargeableWeightG: priceMockParcel(input, profile).chargeableWeightG,
      createdAt: new Date(now).toISOString(),
      status: 'CREATED',
    };
    const scenarioCode =
      input.scenarioCode ??
      (profile.scenarioCode !== 'AUTO'
        ? profile.scenarioCode
        : mockSample(profile.seed, `${shipmentKey}:return`) < profile.returnRate
          ? 'RETURN_3_FAILS'
          : chooseScenario(
              profile.scenarioMix,
              mockSample(profile.seed, `${shipmentKey}:scenario`),
            ));
    record.scenarioCode = scenarioCode;
    const steps = scenarioSteps(
      scenarioCode,
      carrier,
      record.chargeableWeightG ?? input.weightGram,
    );
    const events: MockCallback[] =
      process.env['MOCK_AUTO_TRACKING'] === 'false'
        ? []
        : steps.map((step, i) => ({
            ...step,
            version: 2,
            eventId: `${waybill}:${i + 1}:${step.eventCode}`,
            shipmentKey,
            scenarioId: input.scenarioId,
            carrierCode: carrier,
            packageRef: input.packageRef,
            waybill,
            attempts: 0,
            occurredAt: new Date(
              now + (i + 1) * profile.trackingIntervalMs,
            ).toISOString(),
            ...(step.eventCode === 'REWEIGH' && step.weightGram
              ? {
                  settlementShippingFeeVnd: priceMockParcel(
                    { ...input, weightGram: step.weightGram },
                    profile,
                  ).chargedFeeVnd,
                }
              : {}),
            ...(step.eventCode === 'ADDRESS_CHANGE'
              ? {
                  settlementShippingFeeVnd: (
                    BigInt(record.shippingFeeVnd) +
                    BigInt(profile.addressChangeFeeVnd)
                  ).toString(),
                }
              : {}),
            ...(step.eventCode === 'COD_SHORT'
              ? {
                  codCollectedVnd: (BigInt(record.codVnd) > 10000n
                    ? BigInt(record.codVnd) - 10000n
                    : 0n
                  ).toString(),
                }
              : {}),
          }));
    const result = await this.store.create(record, events);
    if (result.record.fingerprint !== fingerprint)
      throw new ConflictException('MOCK_REFERENCE_PAYLOAD_MISMATCH');
    if (profile.latencyMs)
      await new Promise((resolve) => setTimeout(resolve, profile.latencyMs));
    if (timeout) await this.timeout(profile.timeoutMs);
    return this.view(result.record);
  }
  private view(record: MockShipment) {
    return {
      carrierCode: record.carrierCode,
      packageRef: record.packageRef,
      waybill: record.waybill,
      status: record.status,
      createdAt: record.createdAt,
      labelPath: `/mock3pl/v1/labels/${record.waybill}?scenarioId=${encodeURIComponent(record.scenarioId)}`,
      codVnd: record.codVnd,
      chargedFeeVnd: record.shippingFeeVnd,
      scenarioCode: record.scenarioCode,
      latestEvent: record.latestEvent,
    };
  }
  async lookup(carrier: string, input: MockLookupDto) {
    const row = await this.store.lookup(
      input.scenarioId,
      this.store.shipmentKey(carrier, input.accountRef, input.packageRef),
    );
    return { found: !!row, shipment: row ? this.view(row) : null };
  }
  async cancel(carrier: string, input: MockLookupDto) {
    const { profile, timeout } = await this.fault(
      input.scenarioId,
      carrier,
      'cancel',
    );
    const row = await this.store.cancel(
      input.scenarioId,
      this.store.shipmentKey(carrier, input.accountRef, input.packageRef),
    );
    if (row === 'CONFLICT')
      throw new ConflictException('MOCK_HANDOVER_ALREADY_STARTED');
    if (!row) throw new NotFoundException('MOCK_SHIPMENT_NOT_FOUND');
    if (profile.latencyMs)
      await new Promise((resolve) => setTimeout(resolve, profile.latencyMs));
    if (timeout) await this.timeout(profile.timeoutMs);
    return this.view(row);
  }
  async setProfile(scenario: string, carrier: string, profile: MockProfileDto) {
    scenarioMix(profile.scenarioMix);
    if (profile.errorRate + profile.timeoutRate > 1)
      throw new ConflictException('FAULT_RATES_EXCEED_ONE');
    await this.store.setProfile(scenario, carrier, JSON.stringify(profile));
    return profile;
  }
  async settlement(scenario: string, carrier: string, batchId: string) {
    const rows = (await this.store.all(scenario))
      .filter(
        (r) =>
          r.carrierCode === carrier &&
          ['DELIVERED', 'RETURNED'].includes(r.status),
      )
      .sort((a, b) => a.waybill.localeCompare(b.waybill));
    return [
      'format_version,batch_id,waybill,status,cod_collected_vnd,shipping_fee_vnd,return_fee_vnd,net_vnd',
      ...rows.map((r) => {
        const cod =
          r.status === 'DELIVERED' ? BigInt(r.codCollectedVnd ?? r.codVnd) : 0n;
        const fee = r.status === 'RETURNED' ? BigInt(r.returnFeeVnd) : 0n;
        const shipping = BigInt(r.settlementShippingFeeVnd ?? r.shippingFeeVnd);
        return `1,${batchId},${r.waybill},${r.status},${cod},${shipping},${fee},${cod - shipping - fee}`;
      }),
    ].join('\r\n');
  }
  /** Manual commands use the same signed, durable callback path as automatic scripts. */
  async deliverCallback(event: MockCallback): Promise<void> {
    const destination = process.env['MOCK_CALLBACK_URL'];
    const secret = process.env['MOCK_CALLBACK_SECRET'];
    if (!destination || !secret) {
      await this.store.retry(event);
      return;
    }
    try {
      const url = new URL(destination);
      const allowed = (process.env['MOCK_CALLBACK_ALLOWED_ORIGINS'] ?? '')
        .split(',')
        .map((s) => s.trim());
      if (
        !allowed.includes(url.origin) ||
        url.username ||
        url.password ||
        !['http:', 'https:'].includes(url.protocol)
      )
        throw new Error('Callback destination is not allowed');
      const body = JSON.stringify({
        version: event.version ?? 1,
        eventId: event.eventId,
        carrierCode: event.carrierCode,
        packageRef: event.packageRef,
        waybill: event.waybill,
        status: event.status,
        occurredAt: event.occurredAt,
        ...(event.version === 2
          ? {
              eventCode: event.eventCode,
              ...(event.reasonCode ? { reasonCode: event.reasonCode } : {}),
              ...(event.hub ? { hub: event.hub } : {}),
              ...(event.courier
                ? {
                    courier: {
                      code: event.courier.code,
                      name: event.courier.name,
                      phoneMasked: event.courier.phoneMasked,
                      vehiclePlate: event.courier.vehiclePlate,
                    },
                  }
                : {}),
              ...(event.attempt ? { attempt: event.attempt } : {}),
              ...(event.weightGram ? { weightGram: event.weightGram } : {}),
              ...(event.proof ? { proof: event.proof } : {}),
            }
          : {}),
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      await axios.post(destination, body, {
        timeout: 5000,
        maxRedirects: 0,
        headers: {
          'content-type': 'application/json',
          'x-mock-timestamp': timestamp,
          'x-mock-signature': callbackSignature(secret, timestamp, body),
        },
      });
      await this.store.acknowledge(event);
    } catch {
      await this.store.retry(event);
    }
  }
  private async deliver() {
    if (this.processing) return;
    this.processing = true;
    try {
      for (const scenario of await this.store.scenarios())
        for (const event of await this.store.claim(
          scenario,
          Date.now(),
          process.env['MOCK_AUTO_TRACKING'] === 'false',
        )) {
          if (!(await this.store.advance(event))) {
            await this.store.acknowledge(event);
            continue;
          }
          await this.deliverCallback(event);
        }
    } finally {
      this.processing = false;
    }
  }
}
