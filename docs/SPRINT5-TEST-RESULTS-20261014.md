# Sprint 5 verification — 14 October 2026

Verification ran locally on synthetic disposable services. The integration
matrix below was first run with backend base `63e601d` and frontend base
`566488d`, with the Sprint 5 changes present. After syncing the feature branches
to the latest `develop` commits (`77f42e6` backend, `cceff92` frontend), both
full quality gates were rerun successfully: backend `npm run check:local` passed
on 20 projects (API: 737 passed, 9 skipped; inventory default suite: 133 passed,
224 integration cases skipped without service configuration), and frontend
typecheck, lint, format, tests (430 passed) and production build all passed.
The separately enabled integration matrix below records the earlier run and was
not rerun after that upstream sync. No project/production database was migrated
and no real email or Zalo message was sent.

## Results

| Check                                             | Result                                                                            | Evidence                                                                                                    |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| FE tests                                          | 417 passed on original base; 430 passed after syncing latest `develop`            | `npm test`                                                                                                  |
| FE lint, formatting, TypeScript, production build | Passed on both bases; latest lint has 23 existing warnings                        | `npm run lint`, `npm run format:check`, `npx tsc --noEmit`, `npm run build`                                 |
| BE quality gate                                   | 19 projects on original base; 20 projects passed on latest `develop`              | `npm run check:local`                                                                                       |
| BE API and worker TypeScript                      | Passed                                                                            | `npm exec tsc -- --noEmit -p apps/api/tsconfig.app.json` and worker equivalent                              |
| Inventory integration                             | 224 passed, 15 suites; zero skipped                                               | `nx run inventory:integration --skipNxCache`                                                                |
| IAM integration                                   | 66 passed, 8 suites; zero skipped                                                 | `nx run iam:integration --skipNxCache`                                                                      |
| Catalog integration                               | 63 passed, 8 suites; zero skipped                                                 | `nx run catalog:integration --skipNxCache`                                                                  |
| Orders integration                                | 6 passed; zero skipped                                                            | `nx run orders:test --runInBand --testPathPatterns=integration --skipNxCache`                               |
| Fanout integration                                | 11 passed, including real Redis and local HTTPS receiver                          | `nx run fanout:test --runInBand --testPathPatterns=integration --skipNxCache`                               |
| Evidence storage integration                      | 6 passed on disposable MinIO                                                      | `nx run uploads:integration --skipNxCache`                                                                  |
| DB inbound integration                            | 5 passed                                                                          | `nx run db:test --runInBand --testPathPatterns=integration --skipNxCache`                                   |
| Shipping HTTP/DB constraints                      | 8 passed                                                                          | `nx run api:test --runInBand --testPathPatterns=integration --skipNxCache`                                  |
| Order intake HTTP + DB                            | 15 passed: 14 contract cases and one HTTP/PostgreSQL E2E case                     | `nx run api:test --runInBand --testPathPatterns=order-ingest.controller --skipNxCache` with `ORDERS_TEST_*` |
| New Sprint 5 HTTP contracts                       | 33 passed; part of the BE gate                                                    | `nx run api:test --runInBand --testPathPatterns=inventory-notifications.controller --skipNxCache`           |
| n8n runtime                                       | Three exports, 9 scenarios; 10 Node tests including the parent; zero skipped      | Runtime test command in `infrastructure/n8n/README.md`                                                      |
| SQL replay/RLS/invariants/concurrency             | Passed on PostgreSQL 15 and 16, fresh and legacy upgrade databases, 65 migrations | `packages/db/prisma/tests/run-postgres.sh` in network-isolated disposable containers                        |
| Compose validation                                | All five configurations passed with synthetic environment values                  | `docker compose --env-file <synthetic-file> -f <compose-file> config --quiet`                               |

The default BE gate skips integration tests without service configuration. Those
skips are not counted as passes; the integration runs above explicitly enabled
the corresponding local dependencies. Nx gate task names do not imply an app
TypeScript target exists; API and worker were checked separately with `tsc`.
The default gate ran 1,735 passing tests and skipped 318 integration cases.
The separately enabled database/storage/queue runs passed 390 integration cases,
including one order-intake HTTP/PostgreSQL E2E case. These counts exclude the FE,
n8n and SQL assertion runs and do not double-count the focused HTTP contract tests.

## Regression fixes

- The expiry endpoint combined tenant and platform roles in a single legacy role
  decorator and denied both. It now uses the resource action guard and narrows the
  allowed endpoint roles; HTTP tests cover Owner, Staff, assigned Manager and Ops.
- Notification RLS policies could be bypassed by the tenant-only policy added by
  bootstrap. Restrictive command guards prevent that policy from exposing
  recipient settings or allowing unsupported writes. Tests repeat bootstrap and
  query with unrelated actions and Staff context.
- Fresh bootstrap created the application role after the warning-window helper's
  migration and missed its EXECUTE grant. Bootstrap now grants the scoped helper.
- Concurrent digest claims read PENDING without locking. Claim and outcome now
  lock the scoped row before checking state. A controlled race verifies one claim,
  typed conflicts, idempotent outcomes, wrong-claim rejection and tenant isolation.
- Digest claim/outcome returned HTTP 201 despite their documented 200 response.
  Both actions now explicitly return 200.
- n8n JSON body expressions were invalid at execution time. Correct expressions
  now pass the real runtime. Provider sends do not retry ambiguous results; claim
  and outcome recording retry using the same claim reference.
- Later SKU/warehouse migrations overwrote the CHANNEL and order-normalization
  branches introduced for SS-1159. A new migration restores the exact scoped
  branches while retaining later warehouse rules and the function OID used by RLS.
  Restricted-role intake, normalization, idempotency and impersonation tests pass.
- IAM fixtures omitted the Seller Owner actor, counted unrelated outbox events,
  reused a globally unique session hash and referenced outdated demo emails.
  Fixtures now supply real scoped actors and independent values. The API-worker
  denial assertion verifies zero processing, no audit and unchanged pending state;
  PostgreSQL may hide rows or raise its SYSTEM write guard depending on evaluation.

## Runtime scenarios and setup

Inventory covers receiving/count/QC/review/evidence/stock, putaway planning,
reservations/TTL, live pick eligibility, expiry, notifications and RLS. The
last-unit test issued 100 concurrent requests: one winner and 99 rejections, with
one reserved unit and no negative physical quantity.

n8n tests execute the actual exported business nodes and connections on n8n
2.38.7. Only the digest trigger and endpoint URLs are changed for the fixture:
public health and seller inventory reads, rejected credentials, multiple
EMAIL/ZALO digests, replay, lost claim response, ambiguous provider response,
SMTP recipient rejection, lost outcome response and empty pending list.
The API, SMTP and Zalo gateway are simulated; n8n has no ORCA DB credentials.

PostgreSQL and Redis were published only on loopback ports 15439 and 16379;
MinIO used loopback port 59100. Integration connections explicitly named `*_test`
databases and used `app_user`/`orca_worker_app` for application assertions. Owner
connections were restricted to fixture creation and verification. Broader suites
used the invariant/Sprint 3 fixtures and the marked disposable ORCA demo seed.

## Limits

- Low-stock calculation remains unavailable until P1 supplies approved sales
  velocity and stock threshold inputs.
- SS-1308 putback/cycle count workflow and SS-1309 disposition execution,
  evidence and billing integration remain unimplemented. Passing existing
  inventory primitives does not verify those use cases.
- No full SPA browser journey or full API/worker/Mongo stack E2E was run. HTTP
  contract tests and real database tests cover their stated boundaries.
- SMTP/Zalo external delivery, credentials, gateway configuration and schedule
  activation were not tested against live providers. Workflows remain inactive.
- No load benchmark beyond the existing 100-request contention scenario,
  backup/restore drill or production migration was performed.
- ShellCheck is unavailable locally; no shell files were changed. Compose syntax
  and n8n JSON import/runtime execution were checked separately.

Logs for this run are under `/private/tmp/orca-sprint5-*-20261014.log`.
The three disposable PostgreSQL, Redis and MinIO containers created for this run
were removed after verification. The temporary TLS certificate/key are synthetic.
