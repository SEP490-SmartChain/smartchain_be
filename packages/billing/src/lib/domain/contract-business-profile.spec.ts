import {
  normalizedBusinessProfile,
  wrappedContractText,
} from './contract-business-profile';

const profile = {
  legalName: ' Demo Seller ',
  address: ' Demo address ',
  representativeName: ' Demo Owner ',
  representativeTitle: ' Owner ',
  authorityBasis: ' Self represented ',
  phone: '0900000000',
};

describe('normalizedBusinessProfile', () => {
  it('freezes only the declared contracting party fields with normalized whitespace', () => {
    expect(normalizedBusinessProfile(profile)).toEqual({
      legalName: 'Demo Seller',
      address: 'Demo address',
      representativeName: 'Demo Owner',
      representativeTitle: 'Owner',
      authorityBasis: 'Self represented',
      phone: '0900000000',
    });
    expect(profile.legalName).toBe(' Demo Seller ');
  });
  it.each([
    { legalName: '   ' },
    { address: 'four' },
    { phone: 'invalid' },
    { authorityBasis: 'a'.repeat(201) },
    { representativeName: 'Owner\nAdmin' },
    { registrationNumber: 'invalid number!' },
  ])('rejects invalid party details %s before freezing', (override) => {
    const input = { ...profile, ...override };
    expect(() => normalizedBusinessProfile(input)).toThrow(
      expect.objectContaining({ code: 'COMMERCIAL.BUSINESS_PROFILE_INVALID' }),
    );
  });
});

describe('wrappedContractText', () => {
  it('preserves a short value and wraps long declarations within the reviewed PDF geometry', () => {
    expect(wrappedContractText('Demo Seller')).toBe('Demo Seller');
    const address = 'Địa chỉ mô phỏng '.repeat(15).trim();
    const wrapped = wrappedContractText(address);
    expect(wrapped.split('\n').every((line) => line.length <= 45)).toBe(true);
    expect(wrapped.replace(/\n/g, '')).toBe(address);
    expect(
      wrappedContractText('W'.repeat(250))
        .split('\n')
        .map((line) => line.length),
    ).toEqual([45, 45, 45, 45, 45, 25]);
  });
});
