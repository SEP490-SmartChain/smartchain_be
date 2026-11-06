import 'reflect-metadata';

import { boundedWaveParcelLimit } from './wave-capacity';

describe('bounded pick-wave capacity', () => {
  it('uses the hard limit when no cart capacity is configured', () => {
    expect(boundedWaveParcelLimit()).toBe(50);
  });
  it('honors a smaller manager-selected cart capacity', () => {
    expect(boundedWaveParcelLimit(20)).toBe(20);
  });
  it('never lets the client raise the hard parcel ceiling', () => {
    expect(boundedWaveParcelLimit(1000)).toBe(50);
  });
  it('rejects invalid direct-service input', () => {
    expect(() => boundedWaveParcelLimit(0)).toThrow();
    expect(() => boundedWaveParcelLimit(1.5)).toThrow();
  });
});
