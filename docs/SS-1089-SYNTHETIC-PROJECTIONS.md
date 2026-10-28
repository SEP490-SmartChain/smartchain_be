# SS-1089 — synthetic allocation and carrier projections

Working baseline: RP3 FU-42/UC-77 and FU-35/UC-98 explicitly accept mock order/stock
and parcel/tariff snapshots. Report approval has not been independently verified.
This mode computes the supplied scenario; it does not discover or certify live
inventory, contracts, coverage, capacity or carrier availability.

`POST /api/v1/rules/simulate` keeps its existing request and role boundaries. Add
an optional `projection` object. Published/exact saved rule matching still uses
the existing live policy authorization. Both output types carry
`basis: SIMULATED_INPUT`. Policy-only callers keep the previous pending response.
Missing facts are not filled with operational data. A missing provider returns 503.

## Allocation snapshot

```json
{
  "asOf": "2026-10-26",
  "destinationProvince": "01",
  "destinationRegion": "NORTH",
  "items": [{ "productId": "SKU", "qty": 10, "unitValueVnd": "10000", "trackExpiry": true, "minOutboundDays": 7, "active": true }],
  "warehouses": [{ "id": "HN", "province": "01", "region": "NORTH", "eligible": true, "estimatedFreightVnd": "25000" }],
  "stock": [{ "id": "S1", "warehouseId": "HN", "productId": "SKU", "lotId": "L1", "binId": "B1", "availableQty": 10, "expiresOn": "2026-12-01", "receivedOn": "2026-10-01", "lotStatus": "SELLABLE", "stockState": "SELLABLE", "activePosition": true, "storageZone": true }],
  "codVnd": "100000",
  "buyerFreightVnd": "0",
  "splitPenaltyVnd": "0",
  "expiryRiskVndPerUnitDay": "0"
}
```

All fields are required; `expiresOn` and `estimatedFreightVnd` may be null. Limits:
50 distinct SKU lines, 20 warehouses and 200 distinct positions. Codes are bounded
fictional references, not database lookup keys. Dates are strict calendar dates;
quantities are integers up to 1,000,000; VND is a canonical string up to 18 digits.
Unknown fields, duplicate identities/positions, inconsistent lot metadata and
unresolved SKU/warehouse references are rejected. Sample province/item count/COD,
when present, must agree with the projection. Sample COD excludes buyer freight;
`codVnd` is total collection including `buyerFreightVnd`.

`asOf` is the supplied local business date. Warehouse `eligible` models calendar,
status and capacity; SKU/position/storage flags model their corresponding gates.
They are test facts. The selected rule's strategy applies to this mock candidate
set; this does not claim a live per-warehouse rule/capacity reconciliation.

Allocation owns the pure projection and reuses `planWarehouses`,
`allocationOptions`, `splitCod`, inventory `isAllocatable` and `planFefo`.
Response `allocation` contains candidate supply, per-position lot eligibility,
proposed parcels, exact COD shares and lot/bin quantities. Quarantine/receiving,
blocked/expired and short-shelf-life stock is excluded. Insufficient network stock
returns BACKORDER with zero partial parcels. More than three automatic parcels
returns MANUAL_REVIEW.

TOTAL_COST compares at most 256 minimum-parcel subsets using supplied freight
estimates, split penalty and expiry risk. `globalOptimum` is always false. Missing
estimates produce ALLOCATION_COST_INPUT_REQUIRED/manual review, never zero cost.
These are advisory scenario costs, not an operational quote or a held reservation.

## Carrier snapshot

```json
{
  "measurements": { "weightGram": 1200, "lengthCm": "10", "widthCm": "10", "heightCm": "10" },
  "direction": "OUTBOUND",
  "declaredValueVnd": "100000",
  "tariffs": [
    {
      "serviceId": "00000000-0000-4000-8000-000000000040",
      "version": "sample-v1",
      "eligible": true,
      "policy": { "version": 1, "divisor": 5000, "roundingGram": 500, "returnFeeVnd": "10000", "declaredValuePpm": 0 },
      "bands": [{ "minWeightG": 0, "maxWeightG": null, "includedWeightG": 1000, "stepWeightG": 500, "basePriceVnd": "20000", "stepPriceVnd": "5000" }]
    }
  ]
}
```

All fields are allowlisted. At most 11 tariffs, each with 100 non-overlapping bands.
Service IDs must belong to the selected policy chain. The version, rates, eligibility
and coverage are supplied test facts; sample weight must agree with parcel weight.
Rating reuses `calculateFreight` and `validateBands` for volumetric rounding,
intervals, declared-value and return charges. `carrierQuote` preserves policy
order and proposes the first service with a supplied valid quote. Missing tariff,
weight-band or simulated availability returns UNAVAILABLE with null price.
No live service-limit, contract, coverage or provider verification is claimed.

## Security, compatibility and tests

- Allocation simulation remains Ops-only; carrier simulation remains Admin + Ops.
  Sellers, warehouse roles, Accountant and mixed/legacy identities stay denied.
- The ports have no database/cache/HTTP/queue dependency or actor authority.
  No `allocate`, reservation, stock, order, booking, ledger, audit or outbox write.
  No Admin-only rating preview or private tariff/credential reads are reused.
- Existing catalog target checks still validate the policy's current references.
  Synthetic SKU/warehouse/lot codes never authorize access to those resources.
- No migration, environment variable, dependency, permission or Nx boundary change.
  API composition binds the public shared ports to their owner implementations.
- Unknown snapshot fields fail with RULES.INVALID_FACTS. Rating validation/business
  errors keep existing RATING codes. HTTP response remains the standard envelope.
- Unit tests cover expiry boundaries, FEFO/FIFO, minimum split, BACKORDER, parcel
  cap, exact COD, missing costs, bounded cost search, freight rounding/fallback,
  malformed dates, references, duplicates and authority-bearing payloads.
- HTTP tests use actual pure owner algorithms with synthetic rule/auth/catalog
  boundaries. PostgreSQL rules tests exercise live grants/policies separately;
  neither is represented as live-stock planning or end-to-end booking evidence.
- Frontend validates typed responses, snapshot provenance/references, quantity/COD
  conservation and absence of private fields before showing a result. Editing the
  scenario, rule version or identity invalidates prior results.
