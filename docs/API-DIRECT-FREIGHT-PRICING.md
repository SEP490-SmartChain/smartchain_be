# Freight pricing from carrier APIs

This implementation records the product decision made on 2026-11-18: a seller selects `ECONOMY` (Tiết kiệm) or `EXPRESS` (Nhanh), while ORCA selects the carrier. The seller freight charge for an outbound sales parcel is the price returned for ORCA's carrier account, with no separate manually entered sell tariff or markup. This supersedes BR-53's sell tariff calculation for **outbound sales parcels**. It does not change the legacy return shipment flow.

## Flow

1. Order intake persists `deliveryTier`; omitted values are `ECONOMY`. The idempotency hash binds `EXPRESS`; omitted and `ECONOMY` hash like pre-tier requests so retries with an existing Idempotency-Key stay compatible.
2. Approved cheapest/balanced rate proposals are scoped to `ECONOMY`; fastest proposals are scoped to `EXPRESS`. Approving one tier does not disable the other tier's rules. Legacy rules without a tier are not used by the new outbound path.
3. Once the parcel is packed, the dispatch worker (reading carrier accounts through its packed-shipment scope, `shipment.read`) asks connected GHN/GHTK accounts at the assigned ORCA warehouse for prices using the real destination ward, weight, dimensions, declared value and COD. A matching approved rule limits the candidate services; without one, all active supported services are considered. `ECONOMY` chooses the lowest valid API fee; `EXPRESS` chooses the shortest API delivery estimate, then the lower fee.
4. The selected fee and every candidate quote are frozen in the dispatch snapshot. If the selected carrier refuses the order, the next quoted carrier is used and the seller fee is replaced with that candidate's API quote before a billable event is posted.
5. The seller is charged the frozen prebooking quote of the candidate that booked. Shipment pricing evidence is immutable (`orca_dispatch_evidence_guard`) and the freight ledger source must equal it, so a fee returned by the carrier's Create Order or reference lookup is not re-billed: it is stored as `BOOKING_FEE` evidence (charged and frozen amounts) on the dispatch attempt, and any difference goes through reconciliation. The legacy contract tariff version remains a **contract reference** in the ledger because the existing billable event integrity constraint requires one; its price bands do not calculate the outbound charge.
6. No valid quote means no booking and no freight charge. `EXPRESS` additionally requires an API delivery estimate. Neither a purchase card nor a sell tariff is used as a silent fallback.

## Boundaries

- The live quote adapter is verified for GHN and GHTK. Viettel Post has no verified fee quote contract in this repository; its account is excluded from API priced outbound dispatch until an official contract and tests are added. Legacy return dispatch remains on the existing rating path.
- A carrier can change the fee later after reweighing, address changes or surcharges. Such changes require the existing reconciliation/dispute process; the original billable event is append-only.
- Charging the seller the carrier account's API fee gives ORCA no per-parcel freight markup. Any negotiated rebate or other revenue must be accounted for separately, not inferred from the API response.
- Existing seller contracts still reference a seller freight tariff version for compatibility with signed agreement and ledger constraints. New outbound parcels do not read its price lines.
