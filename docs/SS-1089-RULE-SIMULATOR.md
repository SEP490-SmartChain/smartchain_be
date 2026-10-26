# SS-1089 / SS-1091 — read-only policy simulator

RP3 FU-35 / UC-98 permits carrier simulation for ORCA Admin and Ops Dispatcher.
FU-42 / UC-77 permits allocation simulation for Ops Dispatcher. Both require a
pure PLATFORM principal; database RLS reloads current role/warehouse grants.
The shared transport action is `routing.rule.set`, with the additional UC-77
role check in the service. Sellers, warehouse roles, Accountant and mixed/legacy
identities are denied. Screen access never grants an allocation simulation to
an Admin-only account.

## Request and response

`POST /api/v1/rules/simulate` returns **HTTP 200** and the standard success/error
envelope. It is a preview, not command acceptance. The Swagger schemas document
all request, trace, match and dependency fields.

```json
{
  "kind": "CARRIER",
  "sample": {
    "sellerId": "00000000-0000-4000-8000-000000000020",
    "provinceCode": "79",
    "weightG": 1000,
    "itemCount": 2,
    "codAmountVnd": "0",
    "isCod": false
  }
}
```

`sellerId` is a required synthetic UUID used only as a rule condition/exception
fact. It never sets authentication, effective tenant context or an order owner.
The preview does not read that seller's orders, money, inventory or profile.
Optional sample fields: `provinceCode`, `wardCode`, `warehouseId`, `weightG`,
`itemCount`, `codAmountVnd`, `isCod`. Text is 1–128 characters without padding;
counts/grams are nonnegative safe integers; VND is a canonical decimal string
up to 18 digits. Optional warehouse must be active and visible to the current
platform actor. Missing facts are reported separately from mismatched values.
Unknown fields, rule ASTs, ownership/actor overrides and nested authority fields
are rejected. Explicit zero and false retain their meaning.
Seller, warehouse and candidate rule UUIDs are canonicalized to lowercase before
identity matching. Carrier action references are canonicalized in the preview
without editing the saved definition; a repeated primary/fallback identity is
rejected. Business values such as province codes retain their case.

By default, the server loads current authorized published pointers and their
immutable definitions. A saved-version preview may additionally specify:

```json
{
  "candidate": {
    "ruleId": "00000000-0000-4000-8000-000000000010",
    "version": 3
  }
}
```

This replaces only that rule in the published preview set, or adds its saved
disabled draft for pre-activation testing. It does not publish/enable a rule.
Current drafts and exact historical versions are supported; future, deleted,
inaccessible or differently typed candidates are denied. Historical access is
authorized through the current parent. A newer draft does not change the version
explicitly requested for preview. The effective pointer is read again on the next
request; old Redis cache entries cannot reactivate disabled policies.

Response data:

- `kind`, `mode` (`PUBLISHED` / `SAVED_VERSION`).
- `match`: rule ID/version/name/priority, GLOBAL or SELLER_EXCEPTION scope and
  typed action, or `null`. Matching seller exceptions precede general policies;
  lower priorities win, with stable rule-ID ties (BR-25).
- `trace`: at most 500 visible policies, ordered by that precedence. Outcomes:
  OTHER_SELLER, OTHER_WAREHOUSE, MISSING_FACTS, NOT_MATCHED, MATCHED, SELECTED.
  MATCHED means another matching policy won. Warehouse-scoped rules are excluded
  unless the sample identifies that same warehouse. No foreign seller profile,
  carrier credentials or financial projections are returned.
- `carrierServices`: active primary/fallback ID/name metadata in policy order.
  Metadata resolution is bounded to five 100-entry pages. Unavailable/inactive
  targets fail safely; the simulator never silently selects another service.
- `pending`: ALLOCATION_PREVIEW or CARRIER_QUOTE when the corresponding synthetic
  `projection` was not supplied. Supplied snapshot results resolve that pending
  field. No match has an empty dependency list and no fabricated projection.

Invalid input is 400 (`RULES.INVALID_FACTS`); unauthenticated/forbidden is 401/403;
inaccessible saved versions are 404; invalid current target metadata is 400;
unwired/unresolvable metadata is 503. Existing stable codes and vi/en messages
are reused. The endpoint has no durable mutation/idempotency reference because
repeating a preview creates no business effect and recomputes current policy.

## Delivery boundary

RP3 FU-42/UC-77 takes a mock order and stock snapshot; FU-35/UC-98 takes a mock
parcel and tariff snapshot. Optional projections now implement that mode with
allocation/rating-owned pure ports. They reuse the operational subset, FEFO, COD
and freight arithmetic, and label results `SIMULATED_INPUT`. The API binds the
ports without adding an allocation/rating dependency to rules or bypassing RLS.
Full schema, limitations and verification are in
[synthetic projections](SS-1089-SYNTHETIC-PROJECTIONS.md).

No stock, ledger, reservation, order, rate quote, billing, booking, configuration
history or outbox write is performed. No provider request, queue job or privileged
database context is introduced. Nx rules dependencies stay shared/db/iam;
catalog metadata uses the existing `RoutingTargetDirectory` port. Projection
ports accept supplied data only; no operational inventory/tariff reads are added.
No migration,
new dependency or environment variable is needed.

## Validation

SS-1092 adds unit scenarios, real HTTP/Swagger tests and restricted PostgreSQL
integration for saved/published versions, live assignment revocation and unchanged
physical/audit state. Run `rules:test`, `rules:integration` using the established
disposable database guard, the simulation controller API tests, and the full
repository `npm run check:local`. Only actual runs establish pass results.
