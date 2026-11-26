/**
 * A reverse waybill goes back with the carrier account that delivered the original parcel when
 * that account can quote the return; other connected accounts keep their ranked order behind it.
 * The carrier that holds the buyer's address and order reference can then match the return to
 * the original waybill, so the return is not rebooked with an unrelated carrier.
 */
export function prioritizeOriginalAccount<
  T extends { readonly accountId: string },
>(candidates: readonly T[], originalAccountId: string | null): T[] {
  if (!originalAccountId) return [...candidates];
  const original = candidates.filter((c) => c.accountId === originalAccountId);
  const others = candidates.filter((c) => c.accountId !== originalAccountId);
  return [...original, ...others];
}
