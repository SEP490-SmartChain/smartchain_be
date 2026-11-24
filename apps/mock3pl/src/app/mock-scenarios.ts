import { BadRequestException } from '@nestjs/common';

export const MOCK_SCENARIOS = [
  'HAPPY',
  'FAIL_THEN_OK',
  'RETURN_3_FAILS',
  'REFUSED',
  'DELAYED',
  'LOST',
  'DAMAGED',
  'REWEIGH',
  'COD_SHORT',
  'ADDRESS_CHANGE',
] as const;
export type MockScenarioCode = (typeof MOCK_SCENARIOS)[number];
export interface MockEventMetadata {
  eventCode?: string;
  reasonCode?: string;
  hub?: { code: string; name: string };
  courier?: {
    code: string;
    name: string;
    phoneMasked: string;
    vehiclePlate: string;
  };
  attempt?: number;
  weightGram?: number;
  proof?: { photoUrl: string };
}
export interface MockScenarioStep extends MockEventMetadata {
  status: string;
  eventCode: string;
}

/** Deterministic fixture directory, scoped by carrier; never uses real courier contact details. */
export function mockDirectory(carrier: string): {
  hubs: NonNullable<MockEventMetadata['hub']>[];
  couriers: (NonNullable<MockEventMetadata['courier']> & { hubCode: string })[];
} {
  const hubs = [
    { code: `${carrier}-H1`, name: `${carrier} · Hub nguồn mô phỏng` },
    { code: `${carrier}-H2`, name: `${carrier} · Hub đích mô phỏng` },
  ];
  return {
    hubs,
    couriers: Array.from({ length: 8 }, (_, i) => ({
      code: `${carrier}-C${i + 1}`,
      name: `Shipper mô phỏng ${i + 1}`,
      phoneMasked: `09xx***${String(100 + i)}`,
      vehiclePlate: `59X1-${String(10000 + i)}`,
      hubCode: `${carrier}-H${i < 4 ? 1 : 2}`,
    })),
  };
}
export function scenarioMix(
  value: string,
): readonly { code: MockScenarioCode; weight: number }[] {
  const result = value.split(',').map((part) => {
    const parts = part.trim().split(':');
    const [code, rawWeight] = parts;
    if (parts.length !== 2)
      throw new BadRequestException('INVALID_SCENARIO_MIX');
    if (
      !MOCK_SCENARIOS.some((v) => v === code) ||
      !rawWeight ||
      !/^[1-9]\d{0,3}$/.test(rawWeight)
    )
      throw new BadRequestException('INVALID_SCENARIO_MIX');
    return { code: code as MockScenarioCode, weight: Number(rawWeight) };
  });
  if (
    result.length > MOCK_SCENARIOS.length ||
    new Set(result.map((r) => r.code)).size !== result.length
  )
    throw new BadRequestException('INVALID_SCENARIO_MIX');
  return result;
}
export function chooseScenario(
  value: string,
  sample: number,
): MockScenarioCode {
  const mix = scenarioMix(value);
  const total = mix.reduce((sum, row) => sum + row.weight, 0);
  let at = sample * total;
  for (const row of mix) {
    at -= row.weight;
    if (at < 0) return row.code;
  }
  return 'HAPPY';
}
export function scenarioSteps(
  code: MockScenarioCode,
  carrier: string,
  weightGram: number,
): readonly MockScenarioStep[] {
  const directory = mockDirectory(carrier);
  const source = directory.hubs[0],
    destination = directory.hubs[1];
  const pickupCourier = directory.couriers[0],
    deliveryCourier = directory.couriers[4];
  if (!source || !destination || !pickupCourier || !deliveryCourier)
    throw new BadRequestException('INVALID_SIMULATOR_DIRECTORY');
  const step = (
    eventCode: string,
    status: string,
    extra: MockEventMetadata = {},
  ): MockScenarioStep => ({ eventCode, status, ...extra });
  const start = [
    step('PICKED_UP', 'PICKED_UP', { hub: source, courier: pickupCourier }),
    step('AT_HUB', 'IN_TRANSIT', { hub: source }),
    step('LINEHAUL', 'IN_TRANSIT', { hub: source }),
  ];
  const out = (attempt: number) =>
    step('OUT_FOR_DELIVERY', 'IN_TRANSIT', {
      hub: destination,
      courier: deliveryCourier,
      attempt,
    });
  const delivered = (attempt: number) =>
    step('DELIVERED', 'DELIVERED', {
      hub: destination,
      courier: deliveryCourier,
      attempt,
    });
  const failed = (attempt: number, reasonCode: string) =>
    step('DELIVERY_FAILED', 'DELIVERY_FAILED', {
      hub: destination,
      courier: deliveryCourier,
      attempt,
      reasonCode,
    });
  const returned = [
    step('RETURNING', 'RETURNING', {
      hub: destination,
      courier: deliveryCourier,
    }),
    step('RETURNED', 'RETURNED', { hub: source, courier: pickupCourier }),
  ];
  if (code === 'DELAYED')
    return [
      ...start,
      step('SLA_BREACH', 'IN_TRANSIT', {
        hub: source,
        reasonCode: 'HUB_DELAY',
      }),
    ];
  if (code === 'LOST')
    return [
      ...start,
      step('LOST', 'IN_TRANSIT', { hub: source, reasonCode: 'PARCEL_LOST' }),
    ];
  const arrival = [
    ...start,
    step('AT_HUB', 'IN_TRANSIT', { hub: destination }),
  ];
  switch (code) {
    case 'HAPPY':
      return [...arrival, out(1), delivered(1)];
    case 'FAIL_THEN_OK':
      return [
        ...arrival,
        out(1),
        failed(1, 'CUSTOMER_UNREACHABLE'),
        out(2),
        delivered(2),
      ];
    case 'RETURN_3_FAILS':
      return [
        ...arrival,
        out(1),
        failed(1, 'CUSTOMER_UNREACHABLE'),
        out(2),
        failed(2, 'CUSTOMER_RESCHEDULE'),
        out(3),
        failed(3, 'WRONG_ADDRESS'),
        ...returned,
      ];
    case 'REFUSED':
      return [...arrival, out(1), failed(1, 'CUSTOMER_REFUSED'), ...returned];
    case 'DAMAGED':
      return [
        ...arrival,
        step('DAMAGED', 'IN_TRANSIT', {
          hub: destination,
          reasonCode: 'DAMAGED_IN_TRANSIT',
        }),
        failed(1, 'DAMAGED_IN_TRANSIT'),
        ...returned,
      ];
    case 'REWEIGH':
      return [
        ...arrival,
        step('REWEIGH', 'IN_TRANSIT', {
          hub: destination,
          reasonCode: 'CARRIER_REWEIGH',
          weightGram: Math.min(2000000, Math.ceil(weightGram * 1.5)),
        }),
        out(1),
        delivered(1),
      ];
    case 'COD_SHORT':
      return [
        ...arrival,
        out(1),
        step('COD_SHORT', 'IN_TRANSIT', {
          courier: deliveryCourier,
          reasonCode: 'COD_COLLECTED_SHORT',
        }),
        delivered(1),
      ];
    case 'ADDRESS_CHANGE':
      return [
        ...arrival,
        step('ADDRESS_CHANGE', 'IN_TRANSIT', {
          hub: destination,
          reasonCode: 'RECIPIENT_ADDRESS_CHANGED',
        }),
        out(1),
        delivered(1),
      ];
  }
}
