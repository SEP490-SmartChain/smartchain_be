import { ApplicationError } from '@orca/shared';

export function verifyPackedContents(
  expected: readonly { id: string; qty: number; pickedQty: number }[],
  actual: readonly { itemId: string; qty: number }[],
): void {
  if (
    !expected.length ||
    actual.length !== expected.length ||
    new Set(actual.map((i) => i.itemId)).size !== actual.length ||
    expected.some(
      (item) =>
        item.pickedQty !== item.qty ||
        actual.find((a) => a.itemId === item.id)?.qty !== item.qty,
    )
  ) {
    throw new ApplicationError({
      category: 'BUSINESS_RULE',
      code: 'PACK.CONTENTS_MISMATCH',
      message:
        'Verify every picked item and its exact quantity before packing.',
      messageKey: 'common.conflict',
    });
  }
}
