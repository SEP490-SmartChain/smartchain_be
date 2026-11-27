import {
  estimateReverseParcel,
  type ReverseParcel,
  type ReverseParcelEstimateInput,
} from './reverse-parcel-estimate';

const packed: ReverseParcel = {
  weightG: 1200,
  lengthCm: 30.2,
  widthCm: 20,
  heightCm: 10,
};
const unit: ReverseParcel = {
  weightG: 400,
  lengthCm: 25,
  widthCm: 18,
  heightCm: 4.5,
};

function estimateInput(
  overrides: Partial<ReverseParcelEstimateInput> = {},
): ReverseParcelEstimateInput {
  return {
    lines: [{ qty: 1, unit }],
    parcelUnits: 3,
    packed,
    ...overrides,
  };
}

describe('estimateReverseParcel', () => {
  it('returns the packed parcel rounded up when every packed unit is returned', () => {
    const result = estimateReverseParcel(
      estimateInput({ lines: [{ qty: 3, unit }] }),
    );

    expect(result).toEqual({
      weightG: 1200,
      lengthCm: 31,
      widthCm: 20,
      heightCm: 10,
    });
  });

  it('returns catalog weight times quantity for a partial return', () => {
    const result = estimateReverseParcel(
      estimateInput({ lines: [{ qty: 2, unit }] }),
    );

    expect(result).toEqual({
      weightG: 800,
      lengthCm: 25,
      widthCm: 18,
      heightCm: 5,
    });
  });

  it('caps a partial estimate at the packed parcel', () => {
    const heavy = { ...unit, weightG: 900, lengthCm: 40 };

    const result = estimateReverseParcel(
      estimateInput({ lines: [{ qty: 2, unit: heavy }] }),
    );

    expect(result).toMatchObject({ weightG: 1200, lengthCm: 31 });
  });

  it('returns catalog measurements when the parcel has no packing record', () => {
    const result = estimateReverseParcel(estimateInput({ packed: null }));

    expect(result).toEqual({
      weightG: 400,
      lengthCm: 25,
      widthCm: 18,
      heightCm: 5,
    });
  });

  it('returns null when a partial line has no catalog measurements', () => {
    const result = estimateReverseParcel(
      estimateInput({ lines: [{ qty: 1, unit: null }] }),
    );

    expect(result).toBeNull();
  });

  it('returns null when the estimate exceeds carrier booking bounds', () => {
    const result = estimateReverseParcel(
      estimateInput({
        packed: null,
        lines: [{ qty: 200, unit: { ...unit, weightG: 300 } }],
      }),
    );

    expect(result).toBeNull();
  });
});
