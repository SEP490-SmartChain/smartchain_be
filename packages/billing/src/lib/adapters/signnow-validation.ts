import { commercialError } from '../domain/commercial.errors';

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid();
  return value as Record<string, unknown>;
}
export function array(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > 10000) invalid();
  return value;
}
export function string(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000)
    invalid();
  return value;
}
export function providerId(value: unknown): string {
  const id = string(value);
  if (!/^[a-f0-9]{40}$/i.test(id)) invalid();
  return id;
}
/** Embedded invite metadata appends the API application's name and timestamp to the email. */
export function signerEmail(value: unknown): string {
  const label = string(value);
  const match =
    /^([^\s()@]+@[^\s()@]+)(?: \([^()\r\n]{1,200} API Application \d{13}\))?$/.exec(
      label,
    );
  const email = match?.[1];
  if (!email) invalid();
  return email;
}
export function invalid(): never {
  throw commercialError(
    'SIGNNOW_INVALID_RESPONSE',
    'signNow returned incomplete or inconsistent document data.',
    'DEPENDENCY_RESPONSE',
  );
}
