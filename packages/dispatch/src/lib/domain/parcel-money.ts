import { dispatchFailure } from './dispatch-state';

export interface ChildMoneyEvidence {
  readonly id: string;
  readonly sequence_no: number;
  readonly cod_vnd: string;
  readonly item_value_vnd: string;
}
const integer = (v: string): bigint => {
  if (!/^\d{1,20}$/.test(v)) throw dispatchFailure('INVALID_PACKED_MONEY');
  return BigInt(v);
};
/** Allocation owns COD. Dispatch checks conservation and never adds freight again. */
export function packedMoney(
  children: readonly ChildMoneyEvidence[],
  currentId: string,
  merchandiseCod: string,
  buyerFreight: string,
  declaredValue: string,
): { codVnd: string; declaredValueVnd: string } {
  if (
    children.length < 1 ||
    children.length > 3 ||
    new Set(children.map((c) => c.sequence_no)).size !== children.length
  )
    throw dispatchFailure('INVALID_SPLIT_EVIDENCE');
  const current = children.find((c) => c.id === currentId);
  if (!current) throw dispatchFailure('INVALID_SPLIT_EVIDENCE');
  const cod = integer(merchandiseCod),
    freight = integer(buyerFreight),
    declared = integer(declaredValue);
  if (children.reduce((n, c) => n + integer(c.cod_vnd), 0n) !== cod + freight)
    throw dispatchFailure('COD_CONSERVATION_REQUIRED');
  const first = [...children].sort((a, b) => a.sequence_no - b.sequence_no)[0];
  const total = children.reduce((n, c) => n + integer(c.item_value_vnd), 0n);
  if (declared > 0n && total === 0n)
    throw dispatchFailure('DECLARED_VALUE_ALLOCATION_REQUIRED');
  const shares = new Map(
    children.map((c) => [
      c.id,
      total ? (declared * integer(c.item_value_vnd)) / total : 0n,
    ]),
  );
  if (first)
    shares.set(
      first.id,
      (shares.get(first.id) ?? 0n) +
        declared -
        [...shares.values()].reduce((n, v) => n + v, 0n),
    );
  if (first && integer(first.cod_vnd) < freight)
    throw dispatchFailure('BUYER_FREIGHT_ALLOCATION_REQUIRED');
  return {
    codVnd: integer(current.cod_vnd).toString(),
    declaredValueVnd: (shares.get(current.id) ?? 0n).toString(),
  };
}
