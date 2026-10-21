# SS-1095 / SS-1096 / SS-1097 — receiving packaging assistance

Source: RP3 UC-158, Jira SS-1093 subtasks. SS-1094 provides the optional gateway.
Only assigned Warehouse Staff can request or review assistance on their own verified,
current-round receipt-session photo. This is separate from the generic AI assistant.

## Operator flow

1. Open an arrived ASN in receiving. Take/upload and verify a receipt-session image.
2. Select an uncounted SKU and add a lot row. Photo assistance supports lot-tracked SKUs.
3. Open photo assistance and select an eligible own photo (PNG/JPEG/WebP, at most 4 MiB).
4. Request reading. Raw lot/expiry text is a suggestion; ambiguous dates stay raw text.
5. Compare the physical package, edit the lot code and enter confirmed calendar dates.
   Explicitly check the confirmation and accept. The UI fills only the unsaved lot row.
6. Enter physical quantities and save the normal count. Existing shelf-life quarantine,
   QC, Manager review, stock posting and billing commands still apply independently.

With `AI_ENABLED=false`, missing/unavailable quota/log/provider/storage, or daily quota
exhaustion, manual receiving remains available. No request uses real provider credentials
unless operators explicitly configure SS-1094. No browser API key, prompt, model or URL
is accepted. A gateway timeout remains uncertain; the provider is never retried automatically.

## HTTP contract (SS-1096)

All routes use `/v1/warehouses/{warehouseId}/asns/{asnId}/receiving/packaging-suggestions`,
bearer authentication, UUID-v4 path validation and the standard success/error envelope.
Controller decorators generate the Swagger DTOs and error responses.

| Method / suffix     | Action              | Input / output                                                                                                                                              |
| ------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/availability` | `receipt_ai.read`   | `{enabled, images:[{id,createdAt,note}]}`; only own verified eligible images. Disabled returns an empty image list.                                         |
| POST root           | `receipt_ai.create` | `{operationKey,expectedVersion,inboundLineId,evidenceId}`. Returns `{outcome:"DISABLED",manualEntryAvailable:true}` or `{outcome:"SUGGESTION",suggestion}`. |
| GET `/{id}`         | `receipt_ai.read`   | Read the same operation; includes current receipt/line/evidence identity and round/version.                                                                 |
| POST `/{id}/accept` | `receipt_ai.update` | `{confirmed:true,lotCode?,manufacturedOn?,expiresOn?}` with date-only `YYYY-MM-DD`. Returns the immutable reviewed projection.                              |

Suggestion projection fields: `id`, `receiptId`, `inboundLineId`, `evidenceId`,
`receiptVersion`, `receivingRound`, `state`, `model`, `confidence`, `lotText`,
`expiryText`, `reason`, `accepted`. No private storage keys, signed URLs, seller financial
payload or raw provider response is returned.

`RUNNING` is an unresolved claimed operation. `READY` is model output still awaiting
human review (the persisted AI suggestion remains `PENDING`). `FALLBACK` has a safe
`DISABLED`, `QUOTA_EXCEEDED` or `UNAVAILABLE` reason. `ACCEPTED` retains the raw evidence
and the explicit reviewed values, including `requiresQuarantine`. Acceptance does **not**
mean a physical count was applied: `appliedBusinessOperationRef` remains null.

The request operation UUID is durable and must be reused with identical input after a
lost response. GET resolves a saved result. Acceptance retries must keep the same values.
The UI never fills from an unvalidated, foreign or mismatched response. A crash leaving
`RUNNING` does not initiate another provider attempt; the operator can continue manually.

Errors: 400 malformed or injected input; 401 missing authentication; 403 wrong actor/role
or assignment; 404 inaccessible receipt/photo/own operation; 409 changed version/round,
already counted line or conflicting/immutable operation. Existing count date validation
errors are retained when accepting impossible or missing SKU-required calendar dates.

## Persistence and authorization

Migration `20261020210000_receipt_packaging_ai` reuses `AISuggestion` with purpose
`RECEIPT_PACKAGING`, a dedicated Staff-only RLS branch and immutable source/decision evidence.
Generic `ai.*` roles cannot read these rows. Parent locks serialize claims, acceptance and
physical counts; the `receipt_ai` context cannot mutate the ASN or receipt metadata.
Follow-up migration `20261021090000_receipt_packaging_ai_context_isolation` gates
assignment/source lookups procedurally with invoker rights. Unrelated workers return
false before planning those queries; their existing table privileges remain unchanged.
Live source/assignment is rechecked before provider egress and after inference, outside
external I/O transactions. A count, revoke or new receipt round invalidates late output.
Image bytes are streamed from server-controlled private storage, bounded, signature and
checksum verified; client-supplied URLs/object keys are never fetched.

Inventory depends on shared `PackagingAi`/`EvidenceStorage` ports. The API composition
root supplies the platform gateway and uploads adapters; no inventory-to-platform import
or new package dependency is introduced.

## Deploy and verification

Apply the new migration through the team's normal reviewed deployment workflow before
shipping the endpoint. This change does not migrate any project database or enable AI.
Keep `AI_ENABLED=false` until provider/model, private-storage configuration and data-handling
approval are verified by the team. Real Claude OCR accuracy/credentials were not tested.

Executed locally with synthetic data:

- `npm run check:local`: complete lint/build/runtime/unit gate.
- `node scripts/run-receipt-packaging-tests.mjs`: fresh PostgreSQL replay and 17 restricted
  app-role integration tests for replay, concurrency, foreign images/actors, revoke/races,
  manual fallback, explicit acceptance, quarantine, unrelated worker isolation and absence
  of count/stock side effects. Test URLs accept both loopback hostnames used locally and
  in CI (`127.0.0.1`/`localhost`), with an explicit disposable database marker.
- Upload storage integration: 8 disposable MinIO tests, including bounded private reads,
  checksum failures, uploads and public read denial.
- Full PostgreSQL RLS runner on fresh/upgrade fixtures: 208 PASS assertions. Source SQL
  was streamed into a network-isolated container to avoid host bind-mount overhead.
- FE: 1,077 regression tests, typecheck/lint/format/build, desktop and 390px mobile visual
  checks using the real app with synthetic transport. Checked raw dates left blank,
  explicit confirmation and lost-request/acceptance recovery through the same operation.

Integration suites skipped by the ordinary unit gate are not counted as executed there.
Storage/provider boundaries are synthetic or disposable; no real project data is used.
