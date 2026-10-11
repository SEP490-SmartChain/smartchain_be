# SS-1084 — Routing configuration and immutable versions

This task adds the configuration API and a scoped server loader to SS-1085's pure evaluator.
It covers configuration for RP3 FU-35 (UC-96–97), FU-41 (UC-76), BR-25, BR-42 and BR-43.
ORCA Admin and Ops Dispatcher may configure rules; Ops warehouse scope is rechecked by
PostgreSQL against current assignments. Sellers, warehouse staff, legacy and mixed identities
cannot configure policy. This does not grant a SYSTEM worker a new permission.

## Draft and publication lifecycle

A rule has a draft `version` and a nullable `publishedVersion`. Create saves a disabled draft.
Editing an enabled rule creates another draft while its published snapshot keeps taking effect.
Publishing validates current warehouse/carrier-service metadata and appends a new version that
becomes effective. Disabling clears the effective pointer. Delete is soft deletion and keeps
version/audit evidence. Rollback validates the selected historical definition, copies it into a
new published version and leaves the historical row unchanged. Kind and warehouse scope cannot
be moved after creation; create a separate rule for a different scope.

Every mutation requires a reason (3–500 trimmed characters). Existing-rule mutations require
`expectedVersion`; concurrent stale requests return `RULES.STALE_VERSION` (409) without a partial
write. `operationKey` is a required caller-generated UUID for creation. Retry the same key with
the same initial definition/reason and actor to retrieve the existing rule; a different request
returns `RULES.IDEMPOTENCY_CONFLICT` (409). A retired rule is never revived by a retry.

Reordering is one atomic batch of draft priorities, with a stable lock order and expected version
for each entry. A stale entry rolls back the entire batch. Lower numbers win, with seller
exceptions before general rules and stable rule-ID tie-breaking (BR-25). New draft priorities
must be published individually to take effect; this API does not provide atomic multi-rule
publication. The UI must describe the distinction before saving/publishing.

## HTTP contract

All routes require authenticated PLATFORM identity and return the common API envelope.
List/history use standard cursor pagination, default 20 and maximum 100 items.

| Method and route              | Input or result                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `GET /v1/rules`               | Optional `kind=ALLOCATION` or `CARRIER`; draft metadata and effective pointer                                 |
| `GET /v1/rules/targets`       | Required `kind=WAREHOUSE` or `CARRIER_SERVICE`; paginated active ID/name options, scoped warehouse visibility |
| `POST /v1/rules`              | `operationKey`, `definition`, `reason`; disabled draft (201)                                                  |
| `GET /v1/rules/:id`           | A scoped rule (200)                                                                                           |
| `GET /v1/rules/:id/versions`  | Immutable versions, actor, time, operation and reason                                                         |
| `PATCH /v1/rules/:id`         | `definition`, `expectedVersion`, `reason`; new draft (200)                                                    |
| `PUT /v1/rules/priority`      | `entries: [{id, expectedVersion, priority}]`, `reason`; atomic draft order (200)                              |
| `POST /v1/rules/:id/publish`  | `expectedVersion`, `reason`; dependency-checked publication (201)                                             |
| `POST /v1/rules/:id/disable`  | `expectedVersion`, `reason`; stop applying policy (201)                                                       |
| `POST /v1/rules/:id/rollback` | `targetVersion`, `expectedVersion`, `reason`; new publication (201)                                           |
| `DELETE /v1/rules/:id`        | JSON body `expectedVersion`, `reason`; soft deletion (200)                                                    |

`definition` accepts only `name`, `kind`, `warehouseId` (UUID/null), `exceptionTenantId`
(UUID/null), integer `priority` (0–2147483647), `condition` and `action`. Ownership and effective
state are server controlled. Conditions/actions use the bounded typed AST in
[SS-1085](SS-1085-RULE-EVALUATOR.md); money is a decimal integer VND string, weights are grams.
Allocation actions are NEAREST_WAREHOUSE, EXPIRY_FIRST or TOTAL_COST. Carrier actions use a primary
carrier-service UUID and an ordered, distinct fallback list. Carrier configuration never exposes
account credentials. Warehouse predicate references are also UUIDs, checked against active,
authorized platform metadata at publication/rollback. Downstream execution must still check
current warehouse eligibility and carrier capability; configuration validation is not a
reservation or booking transaction.

Malformed input is 400; missing identity 401; forbidden actor 403; absent/scoped-out resource
404; stale/idempotency conflict 409. Invalid dependencies are 400 and an unwired publication
metadata directory is 503. Safe stable codes and both English/Vietnamese translations are
provided; unexpected driver errors are sanitized by the common filter.

## Persistence and cache

The relational transaction updates the draft/head, appends its immutable version and inserts
`rules.configuration_changed` into the platform outbox with actor, reason, before and after.
The `published_version` composite FK is deferred until transaction commit. PLATFORM history
cannot be updated/deleted; RLS version access inherits the visible parent's warehouse scope.
Existing rows keep a null publication pointer; there is no automatic legacy activation or
production cutover in this change. Migration replay checks fresh and populated legacy databases.

`RulesService.evaluate(actor, kind, verifiedFacts)` reads current authorized publication pointers
from PostgreSQL every request, then reads immutable ASTs from Redis keys
`orca:rules:ast:v1:<ruleId>:<version>` (one-hour TTL). Malformed cache values, mismatched identities
or versions and Redis outages fall back to PostgreSQL. Cached ASTs do not authorize access or
reactivate disabled rules. Existing `REDIS_URL` configuration is reused; no new environment key.
The service replaces any supplied `facts.rules` with server snapshots. HTTP configuration routes
do not accept order facts. P4/P5 must integrate verified facts and an explicitly scoped worker
port before using these rules for automated allocation/booking.

## Verification

- Unit scenarios: bounded AST, metadata, authorization, dependency rejection, draft/publish/rollback,
  fresh effective pointers, wrong/stale cache and Redis failure recovery.
- HTTP scenarios: authentication, validation, success/error envelopes and Swagger DTO contract.
- Real PostgreSQL/RLS: immutable version/audit atomicity, concurrent create/edit, idempotency
  conflict, batch rollback, disabled/deleted policies, unassigned history isolation and revoked grants.
- Migration replay: fresh schema, upgrade with legacy preservation and existing SQL invariants.

Run `npm exec nx -- run rules:test --runInBand --coverage`, and `rules:integration` with
`ORCA_DISPOSABLE_DB=1` plus `RULES_TEST_OWNER_URL`/`RULES_TEST_APP_URL` targeting the same loopback
`*_test` PostgreSQL database (restricted non-owner app role). CI may use the established
`CATALOG_TEST_OWNER_URL`/`CATALOG_TEST_APP_URL` instead. Never point these commands at project or
production data. Full repository gate: `npm run check:local`.

SS-1086's UI and SS-1088's simulator are separate tasks. This change does not claim SS-1080's
entire workflow or production allocation/carrier integration is complete.
