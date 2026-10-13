# SS-985 — Seller and warehouse RLS

Baseline: ORCA Report 3 §2.1/§4.1, UC-03/06/07, BR-01/41, NFR-12.
Uses the existing ORCA resource migrations and SS-977 live warehouse assignments.
RLS controls rows; API projections and action authorization remain separate gates.

| Task   | Implementation                                                                                                                                                                                                               |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SS-986 | Reuses `PrismaService.withOrcaContext/withOrcaActor` and parameterized transaction-local settings; runtime validation rejects malformed UUIDs, mixed identities and human/worker metadata.                                   |
| SS-987 | Bootstrap preserves ENABLE/FORCE RLS and migration-owned resource/action policies; rerunning it removes legacy tenant/admin/worker permissive policies on ORCA resources. Existing auth lookup policies remain compatible.   |
| SS-988 | Uncached `db:rls` Nx target runs a network-isolated disposable PostgreSQL 15 container on every Node CI run. No existing database URL is used.                                                                               |
| SS-989 | Seven-role stock matrix, foreign seller/direct-ID reads, unassigned warehouse writes, role/assignment revocation, unknown/mixed scope and transaction reuse tests; context parameter unit tests and FE stale-response tests. |

## Current contract

Human actors are `TENANT` or `PLATFORM`. `PLATFORM_ALL` is not an actor scope.
Admin/Accountant warehouse reach does not bypass resource/action authorization.
`SYSTEM` is restricted to the separate worker DB role and existing job allowlists.

`app.actor_scope`, `app.seller_user` or `app.platform_user`, `app.current_tenant`,
`app.warehouse` and `app.orca_action` are set with `set_config(..., true)` in the
same transaction as the query. Effective seller/actor come from authentication.
Warehouse/seller filters never supply authority. Policies query current grants
and `platform_user_warehouses`; no `app.warehouse_ids` or stale JWT list is trusted.
Legacy helpers/flags do not satisfy ORCA authorization.

No existing migration is rewritten and no new schema/migration is required.
Bootstrap changes take effect when bootstrap is rerun by deployment tooling;
this work has not applied anything to the project database.

## Frontend

The existing auth profile already exposes `warehouseIds`. FE validates and keeps
it as a server-owned scope snapshot. Identity, actor scope, seller, roles,
permissions or assignments changing increments the auth revision. Protected route
content remounts and old authenticated responses are rejected before reaching
feature state. Token rotation, display-name updates and reordered sets do not
invalidate an unchanged scope. Warehouse filters still require API validation.
Assignment changes made elsewhere become visible on `/auth/me` or session refresh;
backend revocation takes effect on the next request independently of that refresh.
403 preserves the session; 401 retains the existing refresh/retry behavior.

## Validation

```sh
npm exec nx -- run db:rls
npm exec nx -- run db:test --runInBand
npm exec nx -- run-many -t lint build --projects=db --parallel=1
```

The RLS target replays fresh and legacy upgrade migrations, runs bootstrap twice,
then executes existing integrity/worker/provenance/concurrency suites and the new
`two-scope-rls.sql` suite. Assertions use a non-owner role without BYPASSRLS.
Owner access is limited to synthetic fixture setup and catalogue assertions.

FE: run `node --test tests/auth.test.mjs`, then the quality gates in FE `AGENTS.md`.
CI wiring is source configuration, not evidence of a hosted CI run. This does
not certify unimplemented business endpoints, all field projections or NFR-13's
performance target; those require their own feature/benchmark acceptance.

### Local verification — 2026-10-11

- `db:rls`: passed on disposable PostgreSQL 15, including the new seven-role matrix.
- `db:test`: 44 passed; 5 existing inbound integration tests were skipped because
  their explicit disposable DB URLs were not configured.
- Nx lint/build/runtime checks: passed for all 19 projects (25 of 39 tasks cached).
  No separate `typecheck` target exists in this workspace; builds check TypeScript.
- Backend formatting, ShellCheck (error severity) and `git diff --check`: passed.
  Five Compose configurations validated with synthetic environment values and
  `--no-env-resolution`; project service environment files were not loaded.
- FE: 174 tests passed, including 47 auth tests; TypeScript and Vite build passed.
  Lint had no errors. Changed files passed formatting/lint; the repository-wide
  formatting gate has existing style/Windows checkout line-ending issues.
- The earlier complete backend test run was stopped after inventory exceeded the 768 MB
  Node heap limit. That suite and remaining backend suites are not certified by
  this run. No assertion, test configuration or quality gate was weakened.

Pre-commit rerun: `npm run check:local` passed for all 19 projects, 57 tasks
(49 cached). Test summaries total 1,124 passed and 116 existing skips; skipped
integration suites still require their explicit disposable DB URLs. API tests
passed 437/437 executed cases and IAM tests passed 429/429. The validator retains
the compatible `Invalid action` message without echoing untrusted input.
The run used temporary local scheduling settings: one Nx task, one Jest worker
recycled above 384 MB, and a 1,024 MB Node heap cap. Those scheduling changes are
not included in the SS-985 commits. Assertions, suites and hooks remain intact.
Hosted CI and every skipped integration suite remain unverified.

Use separate, sequential commands on a memory-constrained Windows machine:

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=768'
$env:NX_DAEMON = 'false'
$env:CI = 'true'
npm.cmd exec nx -- run db:test --runInBand
npm.cmd exec nx -- run-many --targets=lint,build,runtime-check --parallel=1
```

The heap limit applies per Node process, not to total system RAM. Do not run
frontend/backend gates concurrently. No project database was queried or migrated;
hosted CI execution was not performed.

Browser smoke subsequently ran against a separate disposable `orca_demo_test`
database and the real API using restricted `app_user`. Seller 1 to Seller 2
login switches showed only the current seller's inventory; seller navigation to
`/admin/staff` was denied with the session intact. Manager inventory showed
multiple sellers in an assigned warehouse. Revoking ORCA-DN in the synthetic
fixture blocked the next request and removed the old table; session refresh
removed the warehouse option. The assignment was restored after checking.
FE delayed-response/401/refresh races remain automated regression checks.
See FE `docs/SS-985-SCOPE-ISOLATION.md` for demo accounts and local UI limits.
