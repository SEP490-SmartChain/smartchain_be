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
    phone: input.phone.trim().replace(/[ ()-]/g, ''),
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
    !/^\+?\d{7,15}$/.test(profile.phone) ||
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

export function assertRegisteredBusinessProfile(
  profile: ContractBusinessProfileDto,
  registered: { name: string; phone: string | null; taxId: string | null },
): void {
  const comparableName = (value: string) =>
    value.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  const comparablePhone = (value: string) =>
    value
      .trim()
      .replace(/[ ()-]/g, '')
      .replace(/^\+84(?=\d{9}$)/, '0');
  if (comparableName(profile.legalName) !== comparableName(registered.name))
    throw commercialError(
      'BUSINESS_NAME_MISMATCH',
      'Enter the company name registered for this workspace.',
      'VALIDATION',
    );
  if (
    registered.phone &&
    comparablePhone(profile.phone) !== comparablePhone(registered.phone)
  )
    throw commercialError(
      'BUSINESS_PHONE_MISMATCH',
      'Enter the business contact phone registered for this workspace.',
      'VALIDATION',
    );
  if (
    registered.taxId &&
    profile.registrationNumber !== registered.taxId.trim()
  )
    throw commercialError(
      'BUSINESS_TAX_ID_MISMATCH',
      'Enter the tax ID registered for this workspace.',
      'VALIDATION',
    );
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
