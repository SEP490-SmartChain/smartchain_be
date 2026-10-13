import type { ContractBusinessProfileDto } from '../dto/commercial.dto';
import { commercialError } from './commercial.errors';

/** Seller declarations are frozen contract content, never authorization context. */
export function normalizedBusinessProfile(
  input: ContractBusinessProfileDto,
): ContractBusinessProfileDto {
  const profile = {
    legalName: input.legalName.trim(),
    address: input.address.trim(),
    representativeName: input.representativeName.trim(),
    representativeTitle: input.representativeTitle.trim(),
    authorityBasis: input.authorityBasis.trim(),
    phone: input.phone.trim(),
    ...(input.registrationNumber
      ? { registrationNumber: input.registrationNumber.trim() }
      : {}),
  };
  const bounds = {
    legalName: [2, 150],
    address: [5, 250],
    representativeName: [2, 100],
    representativeTitle: [2, 80],
    authorityBasis: [5, 200],
    phone: [7, 26],
  } as const;
  if (
    Object.entries(bounds).some(([key, [min, max]]) => {
      const value = profile[key as keyof typeof bounds];
      return (
        value.length < min ||
        value.length > max ||
        Array.from(value).some((character) => character.charCodeAt(0) < 32)
      );
    }) ||
    !/^\+?[0-9][0-9 ()-]{6,24}$/.test(profile.phone) ||
    (profile.registrationNumber &&
      !/^[A-Za-z0-9-]{3,30}$/.test(profile.registrationNumber))
  ) {
    throw commercialError(
      'BUSINESS_PROFILE_INVALID',
      'Check the contracting party details before preparing the agreement.',
      'VALIDATION',
    );
  }
  return profile;
}

/** Sender PDF text does not inherit the recipient field's wrapping geometry. */
export function wrappedContractText(value: string): string {
  const lines: string[] = [];
  let remaining = value;
  while (remaining.length > 45) {
    const cut = 45;
    lines.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut);
  }
  lines.push(remaining);
  return lines.join('\n');
}
