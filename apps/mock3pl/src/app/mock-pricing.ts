import { BadRequestException } from '@nestjs/common';

import type { MockProfileDto, MockQuoteDto } from './mock3pl.dto';

function province(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/giu, 'd')
    .toLowerCase()
    .replace(/^(thanh pho|tinh)\s+/u, '')
    .trim();
}

/** Integer-only simulator tariff; quote and booking use the same calculation. */
export function priceMockParcel(
  input: MockQuoteDto,
  profile: MockProfileDto,
): {
  chargedFeeVnd: string;
  chargeableWeightG: number;
  codFeeVnd: string;
  route: 'SAME_PROVINCE' | 'INTRA_REGION' | 'INTER_REGION';
} {
  const dimensions = [input.lengthCm, input.widthCm, input.heightCm].map(
    (d) => {
      if (!/^\d{1,4}(\.\d{1,2})?$/.test(d) || Number(d) <= 0)
        throw new BadRequestException('INVALID_DIMENSIONS');
      const [whole = '0', fraction = ''] = d.split('.');
      return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
    },
  );
  const volume = dimensions.reduce((a, b) => a * b, 1n);
  // centi-cm cubed -> grams, divisor 6000 cm³/kg; round chargeable grams upwards.
  const volumetricG = (volume + 5999999n) / 6000000n;
  const weight =
    BigInt(input.weightGram) > volumetricG
      ? BigInt(input.weightGram)
      : volumetricG;
  const origin = province(input.originProvince ?? '');
  const destination = province(input.destinationProvince ?? '');
  const regions = [
    profile.northProvinces,
    profile.centralProvinces,
    profile.southProvinces,
  ].map((names) => names.split(',').map(province));
  const region = regions.findIndex((names) => names.includes(origin));
  const route =
    origin === destination
      ? 'SAME_PROVINCE'
      : region >= 0 && regions[region]?.includes(destination)
        ? 'INTRA_REGION'
        : 'INTER_REGION';
  const base =
    route === 'SAME_PROVINCE'
      ? profile.shippingFeeVnd
      : route === 'INTRA_REGION'
        ? profile.intraRegionFeeVnd
        : profile.interRegionFeeVnd;
  const extra =
    weight > BigInt(profile.includedWeightG)
      ? weight - BigInt(profile.includedWeightG)
      : 0n;
  const steps =
    (extra + BigInt(profile.weightStepG) - 1n) / BigInt(profile.weightStepG);
  const codFee =
    (BigInt(input.codVnd) * BigInt(profile.codFeeBasisPoints) + 9999n) / 10000n;
  return {
    chargedFeeVnd: (
      BigInt(base) +
      steps * BigInt(profile.additionalWeightFeeVnd) +
      codFee
    ).toString(),
    chargeableWeightG: Number(weight),
    codFeeVnd: codFee.toString(),
    route,
  };
}
