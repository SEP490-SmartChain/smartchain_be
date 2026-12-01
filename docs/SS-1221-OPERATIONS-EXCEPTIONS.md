# SS-1221 — Operations exceptions

Source: Jira SS-1221/SS-1222/SS-1223/SS-1224/SS-1226, current Drive SRS UC-112/113/114 and BR-58. Claims subtask SS-1225 belongs to the separate SS-1314 parent branch.

## API and authority

- `GET /v1/operations/exceptions`: at most 50 rows, exclusive `afterId` UUID cursor, optional `status`, `type`, `warehouseId`. Returns `items`, `nextCursor`, accessible warehouse options and collection health.
- `GET /v1/operations/exceptions/:id`: source reference/seller/business status, current investigation version, eligible assignees and latest 50 immutable investigation operations. No buyer/contact, credentials, queue payload/error/stack or financial projection.
- `POST /v1/operations/exceptions/:id/operations`: `{operationId, expectedVersion, kind, note, assignedToPlatformUserId?}`. Kind is NOTE/ASSIGN/RESOLVE/RETRY; assignment target is accepted only for ASSIGN. A successful retry means durable `QUEUED`, not carrier/stock/payment success.
- `GET /v1/operations/exceptions/:id/correction`: Ops-only editable address, current exception/order versions and supported province/ward options. General list/detail and read-only roles never receive this address projection.
- `POST /v1/operations/exceptions/:id/correction`: same operation reference/version/note plus `expectedOrderVersion`, `recipientAddress`, `toProvinceCode`, `toWardCode`. Only blocked SALES orders without child execution are editable; WITHDRAWAL retains its registered seller destination. No recipient name, phone or monetary field is accepted. Old/new values are immutable private correction evidence; public history exposes only a CORRECT action label. Resubmit validation of the same order and reference atomically with the audit/outbox.
- Ops Dispatcher mutates. Admin and assigned Warehouse Manager read. Other roles are denied. JWT grants are advisory: every read, mutation and idempotent replay uses live DB role/assignment gates. Parent/parcel work requires all related child warehouses. Unattributed intake failures and opaque global queue metadata are available only to assigned Ops or Admin-read.
- Assignees must be active Ops with current resource assignments. Investigation notes require 1–2,000 trimmed characters. The client supplies no seller, queue name, job payload, booking reference, stock movement or financial value.
- Exception path IDs and pagination cursors use the PostgreSQL UUID text format, which includes deterministic IDs stored by system producers. Client operation IDs use UUID v4.

## Atomic recovery

The exception row is locked. A stable request reference and SHA-256 canonical request hash deduplicate an unchanged replay. Changed content/actor conflicts; an old version must refresh. Domain preparation, versioned investigation update, immutable journal and retry outbox commit or roll back together.

The composition adapter delegates to public Orders/Dispatch/Allocation methods. Platform imports no operational domain package. These gateways do not weaken Seller Owner correction or original Manager/Staff wave authorization.

UC-114 loads the supported address dictionary outside the DB transaction. Live role/resource checks and both record versions precede mutation. The committed operation response wins over a later dictionary outage after current scope is rechecked. The correction form reloads both versions from its protected source after conflict, preserves its investigation note and never reuses the stale parent detail version. An uncertain correction can replay without refetching an address after the order has progressed to RECEIVED.

| Source               | Recovery rule                                                                                                                                                                                                                             |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failed normalization | No child execution or business hold; restore RECEIVED and revalidate. A failed/DLQ normalization job left in RECEIVED may retry only with matching stored queue evidence.                                                                 |
| Failed allocation    | No child execution; restore VALIDATED from allocation manual review, or resume VALIDATED/BACKORDER with matching failed/DLQ stage evidence.                                                                                               |
| Packed label         | Verified packing and uncancelled parent. Preserve snapshots/reference. UNKNOWN/REQUESTED stays in verification; only definite FAILED returns to INTENT. Reject labels already obtained, handover, superseded shipments and active leases. |
| Failed wave request  | No resulting wave; original Manager and Staff assignments must remain active. Reuse the same request ID.                                                                                                                                  |
| Unknown queue source | Investigation/assignment only; no arbitrary retry handler.                                                                                                                                                                                |

Resolve independently checks business evidence. Allocation failures require child fulfillment evidence, or completed cancellation; a VALIDATED parent alone does not resolve a failed allocation job. A note never invents business success.

Outbox ownership follows the existing integrity constraint: tenant work is TENANT-owned; warehouse wave work without a tenant is PLATFORM-owned. This does not impersonate a seller: the actor remains the authenticated Ops user in the immutable journal.

## Worker and privacy

The existing worker imports `OperationsWorkerModule`. Every 15 seconds it collects failed/manual-review orders and failed wave requests, scans registered `bull:*:meta` queues, and relays pending operations intents outside the database transaction. The collector and relay have separate allowlisted SYSTEM jobs and narrow SQL entry points; an API principal cannot call them.

Retained failed jobs and dedicated queues ending in `.dlq`, `-dlq`, `_dlq`, `dead-letter` or `dead` are inspected. Raw queue/job names, payloads and errors are not persisted. An opaque SHA-256 queue/job reference deduplicates source metadata. Only validated known business UUIDs are projected; database lookup verifies their tenant/resource relation.

Discovery is bounded at 1,000 queues / 100 SCAN rounds; each pass visits at most 20 queues, rotates the next pass, reads rotating batches of 20 jobs per state and persists at most 500 sanitized observations. Large backlogs produce PARTIAL. Redis failure produces UNAVAILABLE, never zero failures; existing DB investigations remain available. The UI also treats telemetry older than 90 seconds as unavailable/not ready. Completed retained queue jobs can provide resolution evidence for otherwise opaque sources; removed job history does not prove success.

The relay maps only NORMALIZE/ALLOCATE/DISPATCH/PICK_WAVE to canonical queues. Job ID `ops-<operationId>` handles relay redelivery. NORMALIZE includes the durable retry event ID required by its processor and used as history system reference. Existing domain locking/idempotency protects business effects even after queue retention expires. Redis publication failures retain the pending intent and apply bounded backoff.

## Migration and verification

`20261030100000_operations_exception_queue` adds exception version/source dedup, immutable operations and collection health. Helper grants cover both API principals when present; disposable role provisioning restores the same explicit API helper list when `orca_app` is created after migrations. Internal helpers are revoked from PUBLIC. No project database is migrated by this task.

Run `node scripts/run-operations-tests.mjs` for disposable PostgreSQL/Redis acceptance. It reuses the existing allocation test container lifecycle, applies all migrations and invariant fixtures, enables restricted app/worker principals, and removes both containers in `finally`. No project `.env` URL is used to select the test database.

Frontend: `/exceptions`, capability `exceptions.manage` for Ops only, current-session cancellation, strict API schemas, uncertain-request reference reuse, Vietnamese/English labels and Vietnam timestamps. Free-text pending requests remain in page memory and are erased on identity/scope change. A page refresh discards that memory; source revalidation still prevents duplicate completed business effects.

## SS-1221 QA fixes — 2 November 2026

Updated develop baseline: BE0b9eb17 / FE1533af0. Migration `20261102171000_exception_order_retry` supports the allocator's official PARCEL_LIMIT reason without relaxing parcel limits, active-source, live-scope, cancellation or physical-execution guards. Order canRetry now uses the same source/hold/queue-state preflight. PARCEL_LIMIT cannot be resolved merely because the order returned to VALIDATED; allocation must produce child work.

The collector retains the existing investigation while merging NORMALIZE failures only for RECEIVED and ALLOCATE failures only for VALIDATED/BACKORDER without business holds or child work. Retained failures from prior phases cannot replace current-phase evidence. Changed metadata advances the exception version; repeat identical scans do not. Provisioning a restricted API principal after migrations restores the explicit new helper grant too.

The real-component synthetic UI preview is `node tests/fixtures/preview-exceptions.mjs`, port2327, `?role=manager` for read-only. Chrome checks cover Ops Retry to VALIDATED, audit history, disabled Retry once queued, Manager without mutation controls, and clear all-filter defaults. This preview is separate from disposable PostgreSQL/Redis integration and does not claim live full-stack acceptance.

Verification after fixes: disposable PostgreSQL/Redis acceptance passed all 29 cases, including PARCEL_LIMIT, held-order denials, both supported API principals, multi-stage retry and old completion exclusion. The collector's COMPLETED observation is applied only to opaque queue exceptions; known business sources resolve from domain state. FE gates passed 1,386 cases plus types/lint/format/build, with browser verification recorded separately.

## Recovery lifecycle correction — 3 November 2026

Updated develop: BE d4a9678 / FE ad84121. Shared exports keep settlement and operations contracts; `/exceptions` composes the recovery queue and the existing SLA panel under their separate capabilities. SLA ownership/automatic resolution is not replaced by manual recovery.

Additive migration `20261103090000_operations_recovery_lifecycle` consumes old failed-job evidence by linking the latest immutable retry operation to its canonical `ops-<operationId>` job fingerprint. Until that job has a terminal observation, same-phase fresh retries are disabled; same-operation replay remains unchanged. Collector observations retain only a validated finish timestamp alongside the opaque fingerprint. Completion/failure of the exact retry unlocks its lifecycle, while retained earlier failures cannot overwrite it. A later ordinary allocation failure after completed recovery must finish after the retry's terminal observation, using queue timestamps consistently; legacy observations without a terminal timestamp conservatively fall back to command creation time. Phase changes continue to use current order state; child physical work and business holds remain guarded.

Dispatch producers already serialize on the fulfillment row; their deduplication now retains an unresolved ASSIGNED investigation as well as OPEN. No extra worker UPDATE grant is needed, and the assignee/notes remain intact. Resolution may follow a successful higher-index replacement only with the same seller, warehouse, parcel, packing record, direction, return reference, booking reference and frozen dispatch snapshot. The original must be inactive FAILED, not cancelled, with no outstanding uncertain attempts. Carrier success remains independently verified by the dispatch owner; an unrelated active label cannot close the original investigation.

The prior 2 November statement about COMPLETED handling is historical: exact retry completion now updates internal attempt evidence for known order investigations too, without overriding a newer phase's failure or substituting queue completion for business resolution.
