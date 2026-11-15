# SS-1321 — current P2 technical acceptance

Prepared on 27 October 2026 for Lợi Phan. Integrated baseline: BE `771a8f6`,
FE `ff3e04a`. This record separates tested behavior, merged source, deployment
and actual human UAT; it does not supply another person's review or signature.

## Reproduce the current measurement

```sh
node scripts/run-p2-acceptance.mjs
```

Requires the existing locked Node dependencies, Docker, cached
`postgres:16-alpine`, `postgres:15-alpine` (the planning suite's private fixture),
and `redis:7-alpine`. The runner creates fresh services with resource caps and
Docker-assigned loopback ports, replays migrations, provisions restricted app and
worker logins and removes its containers in `finally`. It does not load `.env`,
reuse database/Redis URLs, connect a live AI provider or modify a project database.

Rules and inventory unit and integration targets run serially through local Nx
with cache disabled. Istanbul collects every `src/lib/**/*.ts` file except specs,
including fixture helpers and unexercised production files. Unit/integration
counters are merged per module; line coverage below 70% fails the command.
`coverage/ss1321/result.json` is invalidated before work and records PASSED only
after nonempty suites, benchmark and coverage checks succeed. Raw reports remain
in the ignored coverage directory, not in source control.

The existing InventoryFacade TTL integration guard previously required port 16379,
preventing a dedicated disposable runner from using its own assigned Redis port.
The old-code run executed 316 inventory cases successfully but rejected this one
case before exercising BullMQ. The guard now requires the explicit disposable
marker, valid port, fixed loopback Redis host and a loopback worker `*_test` URL.
No scheduler, worker-role, expiry, release-ledger or duplicate-effect assertion
was removed. The occupied service on 16379 was neither reused nor stopped.

## Measured result

Complete run on 27 October, Node 26.8.1/macOS arm64, production source at the
integrated baseline above plus the test-guard/runner change in this task:

| Module    | Unit                  | Restricted integration                    | Merged line coverage | Branch coverage    |
| --------- | --------------------- | ----------------------------------------- | -------------------- | ------------------ |
| Rules     | 200 passed, 0 skipped | 17 passed, 0 skipped                      | 530/688 = 77.03%     | 554/662 = 83.68%   |
| Inventory | 224 passed, 0 skipped | 317 passed, 5 separate rice cases skipped | 2436/3149 = 77.35%   | 2179/2790 = 78.10% |

All 758 executed cases passed. The five skipped cases are the three rice-seed and
two connected-rice-rehearsal cases below, not integration passes. No test was
newly skipped. The TTL case now executes on the runner's fresh ephemeral Redis.

| Evaluator case       | Mean     | p95      | Maximum  |
| -------------------- | -------- | -------- | -------- |
| Allocation matched   | 0.239 ms | 0.281 ms | 3.175 ms |
| Allocation unmatched | 0.237 ms | 0.297 ms | 0.672 ms |
| Carrier matched      | 0.255 ms | 0.329 ms | 1.095 ms |

Every p95 is below the unchanged 5 ms local target.

Separate seed/rehearsal suites are guarded by their dedicated `orca_ss1099_test`
database and runner. They are not falsely counted as executed by this command;
the connected Screen 1 evidence below records their actual acceptance separately.
The benchmark measures only the compiled evaluator, with validation, 50 active rules
and 5,000 calls per case; it excludes HTTP, database and Redis latency.

## Connected and integration evidence already completed

| Behavior                    | Executed evidence                                                                                        | Outcome and boundary                                                                                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Native receipt photo        | Real browser file chooser, presign/PUT/checksum/confirmation, Manager private preview                    | Synthetic PNG accepted; preview 900×420. Not a fake form-fill screenshot.                                                                                                                              |
| Screen 1 inbound            | Actual React/API, disposable PostgreSQL/RLS and worker                                                   | DN 200 declared → 200 actual → 190 accepted / 10 quarantine → Manager approval → physical putaway 190 → Seller 200 physical / 190 available; wrong scan denied, lot expiry 18/04/2027.                 |
| Lost/stale putaway response | FE regression and five browser scenarios                                                                 | Input retained only for valid same-task retry; revoked/reassigned state cleared, uncertain command locked to exact retry. PR90 merged.                                                                 |
| Simulator                   | Real FE/API plus 10 HTTP checks                                                                          | Split 6/4 and COD 80k/40k, BACKORDER without partial holds, expiry exclusion, role denial, carrier fallback 25000 VND, stale-output invalidation and no operational writes. BE PR151 / FE PR89 merged. |
| Notification                | Real n8n 2.38.7 WF05, public delivery API and Mailpit                                                    | One local 200/190/10/0 email; duplicate attempt sends nothing and stock remains unchanged. User selected local mailbox acceptance; external delivery is unverified.                                    |
| Bin/capacity/QC             | Complete planning/confirmation 69 integration cases; 68 related FE cases                                 | Live scope, capacity/occupancy, wrong-bin denial, conservation, rollback and idempotency; SS-1304 Done with the user's explicit owner-only review exception.                                           |
| Calendar/allocation         | Calendar 17 and actual allocation 48 integration cases; PG15/16 replay/RLS/concurrency                   | Closing/opening/cutoff/holidays/downtime/alternate warehouse/retry/retained work. SS-1305 P2 Done after PR153 merged with 7/7 checks. Deployment migration remains operator-controlled.                |
| Optional packaging AI       | Three Mongo/Redis gateway tests, 17 restricted receipt-AI integration cases and 76 FE receiving/AI cases | Quota/logs/scope/manual fallback and human confirmation tested with synthetic provider output. No live model accuracy claim.                                                                           |

## What still needs actual acceptance

1. **SS-1321:** a real baseline-trace review, UAT/mock-defense reviewer, findings and
   smoke-retest decision. The owner-only exception for SS-1304/1305 does not invent
   these events. The technical evidence can be reviewed now; the final human
   acceptance fields remain unfilled rather than being signed by the agent.
2. **SS-1093, optional UC-158:** server provider key and pinned model are not
   configured locally. A permitted packaging-photo dataset with independently
   labelled lot/expiry and a real provider run is needed before claiming quality.
   The 4 code/doc/test subtasks are Done; the story remains In Review. AI stays off
   and does not block manual inbound or baseline P2 acceptance.
3. **Deployment:** no project migration, real mailbox delivery, production smoke or
   production performance claim is included. Apply the reviewed additive calendar
   migration through the team's deployment workflow.
4. **Other owner:** P5 SS-1266 deadline/history/SLA alerts remain with Ngo Van Tai.
   P2 calendar facts and a working P4 consumer do not implement that P5 workflow.

The local evidence bundle is `sprint-next-work/remaining-closeout-20261027`, with
earlier browser/API artifacts in `connected-acceptance-20261027` and
`ss1304-1305-acceptance-20261027`. It contains synthetic data only. No Jira task
assigned to another member was changed. See the [trace index](SS-1321-P2-ACCEPTANCE-TRACE.md)
for the distinct RP1 feature, RP3 function and WBS use-case namespaces.
