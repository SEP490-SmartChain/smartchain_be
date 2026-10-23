import 'reflect-metadata';
import { verifyPackedContents } from './packed-contents';

describe('verifyPackedContents', () => {
  const items = [
    { id: 'rice', qty: 2, pickedQty: 2 },
    { id: 'milk', qty: 1, pickedQty: 1 },
  ];
  it('accepts every fully picked item once in any scan order', () => {
    expect(() =>
      verifyPackedContents(items, [
        { itemId: 'milk', qty: 1 },
        { itemId: 'rice', qty: 2 },
      ]),
    ).not.toThrow();
  });
  it.each([
    { contents: [{ itemId: 'rice', qty: 2 }] },
    {
      contents: [
        { itemId: 'rice', qty: 2 },
        { itemId: 'rice', qty: 1 },
      ],
    },
    {
      contents: [
        { itemId: 'rice', qty: 3 },
        { itemId: 'milk', qty: 1 },
      ],
    },
    {
      contents: [
        { itemId: 'rice', qty: 2 },
        { itemId: 'foreign', qty: 1 },
      ],
    },
  ])(
    'rejects missing, duplicate, excess or foreign contents without completing packing',
    ({ contents }) => {
      expect(() => verifyPackedContents(items, contents)).toThrow(
        expect.objectContaining({ code: 'PACK.CONTENTS_MISMATCH' }),
      );
    },
  );
  it('rejects a full count when the source pick is incomplete', () => {
    expect(() =>
      verifyPackedContents(
        [{ id: 'rice', qty: 2, pickedQty: 1 }],
        [{ itemId: 'rice', qty: 2 }],
      ),
    ).toThrow(expect.objectContaining({ code: 'PACK.CONTENTS_MISMATCH' }));
  });
});
