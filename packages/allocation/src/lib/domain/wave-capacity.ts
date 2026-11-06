import { pickError } from './pick-scan';

export const PICK_WAVE_MAX_PARCELS = 50;
export const PICK_WAVE_MAX_LINES = 500;

/** Clamp manager-configured cart slots to the non-negotiable physical/system ceiling. */
export function boundedWaveParcelLimit(requested?: number): number {
  if (requested === undefined) return PICK_WAVE_MAX_PARCELS;
  if (!Number.isSafeInteger(requested) || requested < 1)
    throw pickError(
      'INVALID_CAPACITY',
      'Wave capacity must be a positive integer.',
      'VALIDATION',
    );
  return Math.min(requested, PICK_WAVE_MAX_PARCELS);
}
