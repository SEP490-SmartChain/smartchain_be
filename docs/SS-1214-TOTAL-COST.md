# SS-1214 TOTAL_COST allocation

Sources: Jira SS-1214 (SS-1215–1220), SRS UC-75/78 and BR-13–16/25/50/54. Branches start from develop pulled on 30 October 2026. This change does not deploy migrations to a project database.

Current Drive baseline verified in the user's Chrome profile: Google Docs document `132lWmekdLlpF96soylLWTLnE-UBBRPvq`, last edit shown as 14 October. UC-75 explicitly permits a bounded comparison provided it is not presented as a global optimum. BR-16 remains the default nearest/minimum-parcel behavior; the active TOTAL_COST rule explicitly evaluates the cost alternatives described by Jira.

## Selection and evidence

TOTAL_COST continues to be activated by a versioned ALLOCATION rule. The nearest feasible plan is evaluated first, followed by up to 256 deterministic warehouse subsets with at most three parcels. Alternatives with more parcels are considered even when a single warehouse can fulfill the order. Quantities within a subset remain ranked greedy, so this is a bounded comparison, never proof of a global optimum.

This strategy applies to SALES selection. A WITHDRAWAL keeps the seller's named warehouse/lot and records `SELLER_REQUESTED_WAREHOUSE`; it does not require sales-risk inputs to select a warehouse already fixed by the request.

The objective is seller resale freight + expected residual stock write-off + `(parcel count - 1) * ALLOCATION_SPLIT_PENALTY_VND`. Quotes retain seller tariff version/line IDs and SKU measurement basis. Packed measurements still determine final freight. Missing prices, missing expiring-stock declared cost or incomplete stock coverage invalidate the comparison; no valid option produces `MANUAL_REVIEW / ALLOCATION_COST_INPUT_REQUIRED` with no reservations.

The deterministic risk model is `RESIDUAL_UNSOLD_UNITS_OUTBOUND_CUTOFF_V2`. It reuses P1's seller-scoped 30-day sales velocity projection and regional baseline. For each warehouse/SKU, consider eligible lots in FEFO order. Expected remaining sales through a lot's remaining outbound-eligible calendar days (expiry minus warehouse-local current date minus the product's minimum outbound days, clamped to zero) are daily velocity times days, less sales already consumed by earlier lots. Residual unsold units times declared cost give expected write-off. Allocate the selected order first, then recompute that residual loss over the same candidate stock universe. This favors rescuing expiring goods. It is an exposure estimate, not a calibrated statistical probability. Sparse-history evidence is retained explicitly; a zero observed sales rate is conservative, never replaced with invented sales.

VND multiplication and summation use exact integer/rational arithmetic. Fractional expected loss rounds up once per lot to one VND. P1 rates are snapshotted to 12 decimal places. The old flat `ALLOCATION_EXPIRY_RISK_VND_PER_UNIT_DAY` input no longer controls live TOTAL_COST selection.

Decision snapshot v2 records every evaluated option, selected freight/total/loss, P1 model/history and lot cost inputs, and the nearest baseline. `extraShippingFeeVnd` is the positive selected-minus-nearest freight; `savedGoodsValueVnd` is the positive reduction in expected write-off versus that baseline. Values are order totals repeated on allocation decision evidence. They must never be summed across children. If the nearest baseline cannot be priced, its comparison fields are null.

`costSearch.activatingPolicies` retains the warehouse ID and rule ID/version of every eligible TOTAL_COST policy that activated the comparison. The selected warehouse's local policy remains in `matchedRuleId`/`ruleVersion`, including when that warehouse's own strategy is NEAREST_WAREHOUSE. These are separate provenance facts. Existing historical snapshots are not recalculated or rewritten; an absent activatingPolicies field means that provenance was not recorded by the older allocator.

Example: HN freight 20,000; DN freight 33,000; DN has 20 units costing 9,000 each and can sell 10 before its outbound eligibility cutoff. An order rescuing the other 10 units selects DN, records 13,000 extra freight and 90,000 saved goods. The extra freight is already included in the selected seller freight, not an additional billing effect. This change creates no second freight debit.

## API and privacy

`GET /v1/orders/:id` may include `fulfillmentOrders[].allocationCost` for Seller Owner:

```json
{
  "extraShippingFeeVnd": "13000",
  "savedGoodsValueVnd": "90000",
  "globalOptimum": false
}
```

Both VND fields are nullable integer strings. This is an optional compatible addition; legacy TOTAL_COST decisions can return null comparisons. Seller Staff receives no financial explanation fields. The SQL projection independently rechecks own seller, current Owner role, TENANT scope and `orders.read`. It allowlists only the two order-level amounts, never raw tariff/risk snapshots. FE validates separate Owner/Staff schemas and displays the order summary once.

## Migration and validation

`20261030090000_allocation_sales_velocity` permits the P1 aggregate sales projection for the exact existing seller/order-scoped allocation worker. It does not open P1 settings or broaden seller access. The same additive migration adds the restricted Owner explanation function for both supported API principals, `app_user` and `orca_app`. No Prisma model changes are required. Apply the migration before the new API reads; rollback application code first, retaining evidence/functions until no consumer needs them.

Validation: domain regression for feasible split alternatives; exact-money/risk scenarios; service selection and missing-cost tests; disposable PostgreSQL/Redis allocation, migration, role/seller projection and duplicate-effect regression; FE payload privacy and once-per-order display; mandatory repository gates. Results are recorded after execution, not inferred from inspection.

30 October verification: disposable PostgreSQL/Redis allocation suite passed 72/72, including the new Owner/Staff/foreign-seller explanation and repeated allocation checks. A separate grant regression first failed for `orca_app`, then passed with the full 72-case suite after the grant fix. The withdrawal regression likewise first failed, then passed in all 55 service cases and the 156-case allocation package suite. FE TypeScript, format, lint (0 errors; existing warnings), all 1,343 tests and production build passed. A separate read-only reviewer reported no actionable findings, including the grant and withdrawal follow-ups. BE `npm run check:local` completed successfully: format, lint/build/runtime checks for 20 projects and test targets for 19 projects. Environment-dependent integration suites retain their configured skips; the dedicated disposable allocation suite above ran separately.

2 November correction: the risk horizon now ends at the outbound eligibility cutoff, matching P1; non-expiring products retain a null expiry horizon. SALES decisions record TOTAL_COST when bounded cost comparison actually ran, regardless of the chosen warehouse's local rule. Additive migration `20261102170000_total_cost_explanation` also projects historical version-2 bounded-cost snapshots whose recorded reason was NEAREST_WAREHOUSE, without rewriting evidence or broadening authorization. Both repositories incorporate the latest develop (BE 0b9eb17 / FE 1533af0).
