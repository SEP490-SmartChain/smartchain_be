# SS-1324 — shipping, payment and reconciliation acceptance evidence (P5), 22/10/2026

Branch `feat/SS-1288-streaming-shipping-and-cod-reconciliation` in BE and FE (develop + commit `ce44588` merged in
`e13f2c3`). Evidence below was produced locally on Windows 11 / Node v22.23.3 / Docker Desktop
disposable containers. It is not live carrier, SePay or production evidence, and it does not change
Jira status. Simulator evidence is kept separate from staging evidence.

## Scope delivered

| Ticket  | UC / BR / NFR             | Delivered                                                                                                                                                                                                                                                        |
| ------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SS-1266 | UC-102/103, BR-27         | Commit `ce44588`: authenticated GHN/GHTK callbacks, idempotent ingest, parent roll-up, timeline                                                                                                                                                                  |
| SS-1315 | UC-101, BR-58             | Commit `ce44588`: cancel orchestration, CANCEL_UNKNOWN re-check, one freight fee reversal, UI cancel button                                                                                                                                                      |
| SS-1318 | UC-128/129, BR-59/61      | Commit `ce44588`: SePay bank webhook HMAC-SHA256 contract, admission, manual match (UC-127)                                                                                                                                                                      |
| SS-1277 | UC-127–129                | Commit `ce44588`: verified receipt → payment/allocation/ledger, seller activation worker                                                                                                                                                                         |
| SS-1273 | UC-103, BR-46, NFR-15     | Signed `sentAt` on shipment events; n8n WF-07 (verify raw-body HMAC, replay window, projection) → sales channel; channel dedups by eventId and keeps newest eventTime; 503 makes fanout retry                                                                    |
| SS-1317 | UC-70, BR-12/13/46        | `stock.available_changed`: seller × SKU sellable unreserved quantity, version per SKU in the outbox transaction, only subscribed sellers, no on-hand/quarantine; n8n WF-08 → channel with version guard                                                          |
| SS-1316 | UC-139/140, BR-39         | Pure normalization (commit `ce44588`), wired into the streaming worker and posting                                                                                                                                                                               |
| SS-1288 | UC-137–143, BR-39, NFR-11 | Object-storage streaming worker with (row, byte) checkpoint, INVALID row evidence, duplicate-in-file detection; manual match with override evidence; completion posts one COD_CREDIT per parcel across batches; streamed Excel export; carrier disputes (UC-143) |
| SS-1319 | UC-104, BR-21             | Handover deadline from warehouse calendar/cut-off/closed dates/downtime; stalled tracking threshold; deduplicated exceptions that auto-resolve with evidence; Ops queue API/UI with ownership                                                                    |
| SS-1294 | NFR-11, failover demo     | 1,000,000-row end-to-end worker benchmark; Redis + Mock3PL failover drill                                                                                                                                                                                        |
| SS-1324 | UAT                       | This evidence file; FE screens for review/disputes/SLA                                                                                                                                                                                                           |

## Checks actually run

| Check                                                                                  | Result                                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/db/prisma/tests/run-postgres.sh` (postgres:15-alpine, `--network none`)      | 405 PASS: fresh + upgrade migration replay, all prior suites, new `ss-1288-settlement-review.sql`, `ss-1319-sla-exceptions.sql`, `ss-1317-channel-available-stock.sql`       |
| Nx `test` reconciliation / tracking / fanout / shared / api                            | 64 / 48 / 59 (+11 skipped integration) / 33 / 1699 (+20 skipped) passed                                                                                                      |
| `tsc --noEmit` reconciliation, tracking, fanout, api, worker; ESLint changed files     | Clean (existing warnings only)                                                                                                                                               |
| `node --test infrastructure/n8n/channel-sync-workflows.test.mjs`                       | 7/7: forged/tampered/replayed/extra-field events rejected, ACK only on channel confirmation, exports inactive without saved execution data, mockchannel dedup/stale handling |
| `node scripts/test-dispatch-redis.mjs` (Redis 7 + built Mock3PL)                       | 4/4: GHTK 100% failure opens its breaker, booking falls back to VTP, no GHTK label; breaker thresholds, environment separation, single probe, fail closed without Redis      |
| FE `tsc --noEmit`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build` | 0 errors; 1,108 tests passed (7 new in `ss-1324-reconciliation-sla.test.mjs`); build passed with the existing chunk-size warning                                             |

The disposable SQL tests cover role/job denial (Accountant vs Ops vs worker, Warehouse Staff/Accountant
denied the SLA queue, revoked Manager assignment), cross-seller outbox reads, idempotent replays,
append-only correspondence and one-effect-per-parcel posting.

## NFR-11 benchmark (SS-1294)

`node dist/scripts/settlement-benchmark.cjs pipeline tmp/settlement-1m.csv` runs the real
`SettlementIngestService` (Prisma, `orca_worker_app`, one transaction per 1,000-row chunk) against a
disposable PostgreSQL 16 container; the file is read through the storage port from local disk.

| Run (1,000,000 rows, 1,000 malformed, 50.7 MB file)             | Elapsed | RSS baseline → peak | Peak heap |
| --------------------------------------------------------------- | ------- | ------------------- | --------- |
| Default Node heap, owner + worker Prisma engines in one process | 248 s   | — → 252 MB          | —         |
| Default Node heap, worker engine only                           | 412 s   | 141 → 222 MB        | 120 MB    |
| `node --max-old-space-size=64`, worker engine only              | 363 s   | 139 → 153 MB        | 40 MB     |

All 1,000,000 rows were stored exactly once (1,000 as INVALID evidence) in 1,000 chunk transactions.
The default-heap peak is garbage-collection lag, not a leak: with a 48–64 MB heap cap the same pipeline
stays flat (200,000-row check: 141 → 185 MB default vs 131 → 139 MB at 48 MB, and it was faster).
Elapsed time varies with laptop load (248–412 s), all under ten minutes.

**Result:** NFR-11 met for the ingest pipeline process when the worker runs with a bounded heap
(`NODE_OPTIONS=--max-old-space-size=<n>`). The production worker also loads every other module, so its
own baseline must be measured in the worker container with `docker stats` before setting `<n>`;
deployment files were not changed here.

## Not verified / remaining risk

- No live GHN/GHTK staging callback, cancel or settlement file; GHN/GHTK settlement CSV schemas are not
  documented in the repo, so only the simulator format v1 is accepted.
- n8n WF-07/WF-08 were not executed inside an n8n runtime (image not available offline); the HMAC,
  replay and channel logic were tested as the exact functions embedded in the Code nodes.
- Object-storage (S3/MinIO) range-read latency is excluded from the benchmark.
- `npm run check:local` (parallel 2): Prettier, lint, typecheck, build and every test target passed except `iam:test` (Windows `UNKNOWN: unknown error, read` while loading files under load) and `orders:test` (5 s timeouts). Re-run alone with `--parallel=1` both passed (545 and 89 + 15 skipped). The pre-commit hook may need `CHECK_LOCAL_PARALLEL=1` on this machine.
- Available-stock sync is periodic (default 60 s), not per inventory transaction; channels are
  eventually consistent and never write ORCA stock.
- Restock of picked goods on full fulfillment cancellation stays with P4 (UC-50).
