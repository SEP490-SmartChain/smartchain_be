import { createHash } from 'node:crypto';

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { MOCK_EVENT_CODES, type MockManualEventDto } from './mock3pl.dto';
import { mockDirectory, scenarioSteps } from './mock-scenarios';
import { Mock3plService } from './mock3pl.service';
import {
  Mock3plStore,
  type MockCallback,
  type MockShipment,
} from './mock3pl.store';

const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  CREATED: ['PICKUP_ASSIGNED', 'PICKUP_FAILED', 'PICKED_UP'],
  LABEL_CREATED: ['PICKUP_ASSIGNED', 'PICKUP_FAILED', 'PICKED_UP'],
  PICKED_UP: [
    'AT_HUB',
    'LINEHAUL',
    'OUT_FOR_DELIVERY',
    'DELIVERY_FAILED',
    'RETURNING',
    'LOST',
    'DAMAGED',
    'REWEIGH',
    'SLA_BREACH',
  ],
  IN_TRANSIT: [
    'AT_HUB',
    'LINEHAUL',
    'OUT_FOR_DELIVERY',
    'DELIVERY_FAILED',
    'DELIVERED',
    'RETURNING',
    'LOST',
    'DAMAGED',
    'REWEIGH',
    'COD_SHORT',
    'ADDRESS_CHANGE',
    'SLA_BREACH',
  ],
  DELIVERY_FAILED: [
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'RETURNING',
    'LOST',
    'DAMAGED',
    'ADDRESS_CHANGE',
  ],
  RETURNING: ['AT_HUB', 'RETURNED', 'DAMAGED', 'LOST'],
  DELIVERED: ['DAMAGED'],
  RETURNED: [],
  CANCELLED: [],
};
@Injectable()
export class MockControlService {
  constructor(
    private readonly store: Mock3plStore,
    private readonly simulator: Mock3plService,
  ) {}
  async shipment(scenarioId: string, waybill: string): Promise<MockShipment> {
    if (!/^(GHN|GHTK|VIETTEL_POST)-[a-f0-9]{20}$/.test(waybill))
      throw new BadRequestException('MOCK_WAYBILL_INVALID');
    const row = await this.store.findByWaybill(scenarioId, waybill);
    if (!row) throw new NotFoundException('MOCK_SHIPMENT_NOT_FOUND');
    return row;
  }
  async list(
    scenarioId: string,
  ): Promise<
    readonly (MockShipment & { readonly allowedEvents: readonly string[] })[]
  > {
    return (await this.store.all(scenarioId))
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) ||
          a.waybill.localeCompare(b.waybill),
      )
      .slice(0, 100)
      .map((row) => ({ ...row, allowedEvents: ALLOWED[row.status] ?? [] }));
  }
  async pause(
    scenarioId: string,
    waybill: string,
    paused: boolean,
  ): Promise<{ paused: boolean }> {
    const row = await this.shipment(scenarioId, waybill);
    if (
      !(await this.store.pause(
        scenarioId,
        this.store.shipmentKey(row.carrierCode, row.accountRef, row.packageRef),
        paused,
      ))
    )
      throw new ConflictException('MOCK_SHIPMENT_CHANGED');
    return { paused };
  }
  async emit(
    waybill: string,
    input: MockManualEventDto,
  ): Promise<{ accepted: true; eventId: string }> {
    if (!/^(GHN|GHTK|VIETTEL_POST)-[a-f0-9]{20}$/.test(waybill))
      throw new BadRequestException('MOCK_WAYBILL_INVALID');
    const eventId = `${waybill}:manual:${input.requestRef}`;
    const commandFingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          input.eventCode,
          input.reasonCode ?? '',
          input.courierCode ?? '',
          input.hubCode ?? '',
          input.attempt ?? null,
          input.weightGram ?? null,
          input.codCollectedVnd ?? '',
        ]),
      )
      .digest('hex');
    const prior = await this.store.command(input.scenarioId, eventId);
    if (prior) {
      if (prior.commandFingerprint !== commandFingerprint)
        throw new ConflictException('MOCK_COMMAND_REFERENCE_CONFLICT');
      await this.simulator.deliverCallback(prior);
      return { accepted: true, eventId };
    }
    const row = await this.shipment(input.scenarioId, waybill);
    if (!ALLOWED[row.status]?.includes(input.eventCode))
      throw new ConflictException('MOCK_INVALID_EVENT_TRANSITION');
    const directory = mockDirectory(row.carrierCode);
    const courier =
      directory.couriers.find((c) => c.code === input.courierCode) ??
      directory.couriers[input.eventCode.startsWith('PICK') ? 0 : 4];
    const hub =
      directory.hubs.find((h) => h.code === input.hubCode) ??
      directory.hubs[
        input.eventCode === 'RETURNED' || input.eventCode.startsWith('PICK')
          ? 0
          : 1
      ];
    if (
      !courier ||
      !hub ||
      (input.courierCode && courier.code !== input.courierCode) ||
      (input.hubCode && hub.code !== input.hubCode)
    )
      throw new BadRequestException('MOCK_DIRECTORY_REFERENCE_INVALID');
    if (
      ['DELIVERY_FAILED', 'PICKUP_FAILED'].includes(input.eventCode) &&
      !input.reasonCode
    )
      throw new BadRequestException('MOCK_FAILURE_REASON_REQUIRED');
    const status =
      input.eventCode === 'PICKED_UP'
        ? 'PICKED_UP'
        : input.eventCode === 'DELIVERED'
          ? 'DELIVERED'
          : input.eventCode === 'DELIVERY_FAILED'
            ? 'DELIVERY_FAILED'
            : input.eventCode === 'RETURNING'
              ? 'RETURNING'
              : input.eventCode === 'RETURNED'
                ? 'RETURNED'
                : input.eventCode.startsWith('PICKUP')
                  ? 'LABEL_CREATED'
                  : ['AT_HUB', 'LINEHAUL', 'OUT_FOR_DELIVERY'].includes(
                        input.eventCode,
                      ) && row.status !== 'RETURNING'
                    ? 'IN_TRANSIT'
                    : row.status;
    const now = new Date(
      Math.max(Date.now(), Date.parse(row.updatedAt ?? row.createdAt) + 1),
    ).toISOString();
    const event: MockCallback = {
      eventId,
      commandFingerprint,
      manual: true,
      version: 2,
      scenarioId: input.scenarioId,
      shipmentKey: this.store.shipmentKey(
        row.carrierCode,
        row.accountRef,
        row.packageRef,
      ),
      carrierCode: row.carrierCode,
      packageRef: row.packageRef,
      waybill,
      status,
      eventCode: input.eventCode,
      occurredAt: now,
      attempts: 0,
      hub,
      courier,
      ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      attempt: input.attempt ?? row.latestEvent?.attempt ?? 1,
      ...(input.weightGram ? { weightGram: input.weightGram } : {}),
    };
    if (input.eventCode === 'REWEIGH') {
      if (!input.weightGram)
        throw new BadRequestException('MOCK_REWEIGH_WEIGHT_REQUIRED');
      const profile =
        row.tariff ??
        (await this.simulator.profile(input.scenarioId, row.carrierCode));
      const oldWeight =
        row.chargeableWeightG ?? row.weightGram ?? input.weightGram;
      const oldSteps = Math.max(
        0,
        Math.ceil((oldWeight - profile.includedWeightG) / profile.weightStepG),
      );
      const newWeight = Math.max(input.weightGram, row.volumetricWeightG ?? 1);
      const newSteps = Math.max(
        0,
        Math.ceil((newWeight - profile.includedWeightG) / profile.weightStepG),
      );
      const delta =
        BigInt(newSteps - oldSteps) * BigInt(profile.additionalWeightFeeVnd);
      const revised =
        BigInt(row.settlementShippingFeeVnd ?? row.shippingFeeVnd) + delta;
      event.settlementShippingFeeVnd = (revised > 0n ? revised : 0n).toString();
    }
    if (input.eventCode === 'COD_SHORT') {
      if (
        input.codCollectedVnd === undefined ||
        BigInt(input.codCollectedVnd) >= BigInt(row.codVnd)
      )
        throw new BadRequestException('MOCK_COD_SHORT_AMOUNT_INVALID');
      event.codCollectedVnd = input.codCollectedVnd;
    }
    if (input.eventCode === 'ADDRESS_CHANGE') {
      const profile =
        row.tariff ??
        (await this.simulator.profile(input.scenarioId, row.carrierCode));
      event.settlementShippingFeeVnd = (
        BigInt(row.settlementShippingFeeVnd ?? row.shippingFeeVnd) +
        BigInt(profile.addressChangeFeeVnd)
      ).toString();
    }
    const queued = await this.store.queueCommand(
      event,
      row.status,
      row.updatedAt ?? row.createdAt,
    );
    if (queued === 'STALE')
      throw new ConflictException('MOCK_SHIPMENT_CHANGED');
    if (queued === 'CONFLICT')
      throw new ConflictException('MOCK_COMMAND_REFERENCE_CONFLICT');
    await this.simulator.deliverCallback(queued);
    return { accepted: true, eventId };
  }
  async fastForward(
    scenarioId: string,
    waybill: string,
    requestRef: string,
    maxSteps = 12,
  ): Promise<{ accepted: true; emitted: number }> {
    const row = await this.shipment(scenarioId, waybill);
    await this.pause(scenarioId, waybill, true);
    const steps = scenarioSteps(
      row.scenarioCode ?? 'HAPPY',
      row.carrierCode,
      row.chargeableWeightG ?? row.weightGram ?? 1000,
    );
    const latest = row.latestEvent;
    let start = 0;
    if (latest?.eventCode) {
      const at = steps
        .map(
          (step) =>
            step.eventCode === latest.eventCode &&
            (!step.attempt || step.attempt === latest.attempt) &&
            (!latest.hub || step.hub?.code === latest.hub.code),
        )
        .lastIndexOf(true);
      if (at >= 0) start = at + 1;
    }
    let emitted = 0;
    for (const [i, step] of steps.entries()) {
      if (i < start) continue;
      if (emitted >= maxSteps) break;
      const current = await this.shipment(scenarioId, waybill);
      if (['DELIVERED', 'RETURNED', 'CANCELLED'].includes(current.status))
        break;
      const eventCode = step.eventCode;
      // Scripts and manual controls share the closed event vocabulary.
      if (!isManualCode(eventCode))
        throw new BadRequestException('MOCK_SCENARIO_EVENT_INVALID');
      await this.emit(waybill, {
        scenarioId,
        requestRef: `${requestRef}:${i}`,
        eventCode,
        ...(step.reasonCode ? { reasonCode: step.reasonCode } : {}),
        ...(step.hub ? { hubCode: step.hub.code } : {}),
        ...(step.courier ? { courierCode: step.courier.code } : {}),
        ...(step.attempt ? { attempt: step.attempt } : {}),
        ...(step.weightGram ? { weightGram: step.weightGram } : {}),
        ...(eventCode === 'COD_SHORT'
          ? {
              codCollectedVnd: (BigInt(current.codVnd) > 10000n
                ? BigInt(current.codVnd) - 10000n
                : 0n
              ).toString(),
            }
          : {}),
      });
      emitted++;
    }
    return { accepted: true, emitted };
  }
}
function isManualCode(
  value: string,
): value is (typeof MOCK_EVENT_CODES)[number] {
  return MOCK_EVENT_CODES.some((code) => code === value);
}
