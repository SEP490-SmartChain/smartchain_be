# SS-1300 — billable-event keys and frozen service pricing

## Baseline and scope

Source: ORCA Task List S14 and its cross-package `BillingFacade.record` contract;
Report 3 UC-120, BR-34/35/36/43/51/53. The working source is
`Report3_Software Requirement Specification (5).docx`, SHA-256
`f2aa4c924072ceda478529730ce7b4a76ef201bb0662121288e4d5f4c25b6abb`.
Approval status is not independently verified. This task extends the existing
SS-999 implementation without a new package, dependency, endpoint or UI.

The branch originally started at `origin/develop` (`7ada5c1`), which includes SS-999.
It now integrates develop at `f153aa7`, including the merged SS-1022 invoice consumer.
SS-1022 owns scheduling, period closure and pending-plan orchestration; SS-1300
retains those behaviors while adding frozen effect keys and pricing snapshots.

## Frozen business identity

BR-35's logical identity is seller + fee type + reference type + reference ID.
The database stores the server-owned component as an additional discriminator:
`(tenant_id, fee_type, ref_type, ref_id, component_key)`. Components represent
parts of one logical fee, never independent retries chosen by a producer.

For service fees, retain SS-999's stricter unique index on
`(tenant_id, fee_type, ref_id, component_key)`. Renaming `refType` for an existing
fee/reference is a conflicting replay rather than permission to charge again.
The allowed component keys remain `service-included-v1` and
`service-charge-v1`; callers cannot supply their own component.

| Producer/effect     | Stable reference                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| SALES pick/pack     | Original parent order, `refType=ORDER`, quantity 1; split parcels never multiply the allowance                     |
| WITHDRAWAL handling | Original withdrawal parent; same order unit, no SALES allowance consumption                                        |
| Inbound cartons     | Owner-validated completed receiving operation and actual physical carton count                                     |
| Return inspection   | Owner-validated completed inspection/returned parcel                                                               |
| Storage             | Durable seller/day operation; the producing storage workflow owns aggregation and its original snapshot references |
| Material/combo      | Owning committed consumption/service operation                                                                     |
| Freight             | Existing dispatch parcel/shipment business reference and component; never repost through the service facade        |

Except for the established `ORDER` rule, producer-specific reference labels are
not renamed or restricted by this task. Owners agree the label and the logical
unit before integration, then retain both on every retry. Delivery UUIDs,
attempt numbers, queue IDs and Redis TTLs are not financial business keys.

The immutable content hash includes only the allowlisted command fields:
seller, fee type, reference type/ID, normalized exact quantity, original event
instant, source contract and order kind. Unknown runtime properties, attempted
caller prices and transport metadata cannot alter that identity or pricing.
Each delivery must still match its committed, scoped source intent.

An identical replay returns the original IDs in included-then-charge order and
the original amount before reading current tariffs or consuming usage again.
For an otherwise valid command, changed quantity, event time, contract,
order kind or reference label returns `COMMERCIAL.BILLING_REPLAY_CONFLICT`.
Different delivery IDs may replay the same effect; a distinct fee type remains
a distinct effect even when its reference UUID matches another fee type.

## Pricing evidence

BR-34 requires the contract-assigned tariff effective at the original event
time. Persisted event columns retain version reference, quantity, unit, charged
unit price and whole-VND amount. New service events use calculation snapshot
version 2, retaining all version-1 fields and adding:

```json
{
  "schemaVersion": 2,
  "tariff": {
    "id": "<assigned tariff version UUID>",
    "code": "<tariff family>",
    "versionNo": 1,
    "effectiveFrom": "2026-01-01T00:00:00.000Z",
    "effectiveTo": null,
    "rate": {
      "feeType": "STORAGE_M3_DAY",
      "unit": "M3_DAY",
      "lowerBound": "0",
      "upperBound": null,
      "unitPriceVnd": "1000",
      "rounding": "CEIL_VND"
    }
  }
}
```

The rate is copied from the single selected half-open quantity band. Exact
decimal strings are retained; the snapshot contains no JavaScript float money.
The tariff version plus fee/unit/band identifies the selected configured rate.
Included and charged components keep that same configured rate evidence even
when the included component's charged unit price and amount are both zero.
Contract/plan IDs, allowance, usage-before, business period/timezone, original
source event and payload hash remain frozen alongside the rate.

Later catalog publication, retirement or effective-window closure never rewrites
this object. Replay uses the stored result. Version-1 events remain valid,
immutable and replayable under their original hash; no historical event is
backfilled or repriced. Consumers must tolerate both snapshot versions.
Malformed legacy input containing unsupported fields is not silently migrated.

## Boundaries and acceptance

- Authenticated seller context and the committed source determine authority.
  No seller financial-write API or new worker grant is introduced.
- Seller locking, usage, event components, OPERATING debit and intent completion
  retain the existing atomic transaction and unique constraints.
- Billable events and ledger entries stay append-only, including for the table
  owner. Corrections use an explicit ADJUST/reversal flow, not mutation here.
- SS-1022 reads the stored event; it must not charge or look up a new price when
  issuing a document. Payment evidence and invoice settlement remain separate.
- Existing dispatch/freight snapshots and fallback behavior remain unchanged.

Acceptance covers concurrent duplicate delivery, a different delivery UUID,
irrelevant command metadata/caller prices, conflicting immutable content,
fee-type separation, included/charged rate evidence, selected-band boundaries,
catalog changes after commitment and DB rejection of event update/delete.
Run `node scripts/run-service-billing-tests.mjs` for real restricted-role
PostgreSQL regression and `npm exec nx -- run billing:test --runInBand` for unit
coverage. Full `db:rls` and `npm run check:local` remain required before delivery.

No schema migration, project database update or environment change is needed.
