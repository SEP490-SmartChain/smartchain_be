import { ApplicationError } from '../errors';

/** Bounded synthetic snapshots shared by allocation and rating; never an actor/context parser. */
export function invalidSimulationInput(): never {
  throw new ApplicationError({
    category: 'VALIDATION',
    code: 'RULES.INVALID_FACTS',
    message: 'Review the simulated snapshot, references, dates and units.',
    messageKey: 'rules.invalidFacts',
  });
}
export function simulationObject(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalidSimulationInput();
  const record: Record<string, unknown> = Object.fromEntries(
    Object.entries(value),
  );
  if (Object.keys(record).some((key) => !keys.includes(key)))
    return invalidSimulationInput();
  return record;
}
export function simulationText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[\w .:/-]{1,128}$/.test(value) ||
    value.trim() !== value ||
    ['__proto__', 'prototype', 'constructor'].includes(value)
  )
    return invalidSimulationInput();
  return value;
}
export function simulationInteger(
  value: unknown,
  min = 0,
  max = 1_000_000,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    return invalidSimulationInput();
  return value;
}
export function simulationBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') return invalidSimulationInput();
  return value;
}
export function simulationMoney(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(value))
    return invalidSimulationInput();
  return value;
}
export function simulationDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return invalidSimulationInput();
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== value
  )
    return invalidSimulationInput();
  return value;
}
export function simulationArray(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max)
    return invalidSimulationInput();
  return value;
}
export function simulationUnique(values: readonly string[]): void {
  if (new Set(values).size !== values.length) invalidSimulationInput();
}
