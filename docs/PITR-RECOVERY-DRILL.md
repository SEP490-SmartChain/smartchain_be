# Local WAL recovery and application smoke

Requirements: Node 22, installed workspace dependencies and Docker with `postgres:16-alpine`.
Run from the backend root:

```sh
node scripts/run-pitr-drill.mjs --out=dist/pitr-drill
```

The command prints the absolute path of its `PITR-RESULT.json` and exits nonzero on failure.
Every invocation creates a fresh `run-*` directory underneath `--out`. Previous runs and
unrelated `backup`/`archive` directories remain intact. File/symlink output targets are rejected.
Containers, volumes and published loopback ports belong exclusively to that invocation.
No project database URL or `.env` is used to choose a database.

## Recovery story

1. Create PostgreSQL 16 and replay the repository migrations. Provision the same restricted app
   role used by the inventory integration runners **before** taking the backup.
2. Seed two fictional sellers with real ORCA stock positions, opening inventory movements and
   one historical return header. Staff upload checksum-bound image bytes, submit a blind count
   and Manager approves it through the real HTTP controllers and services.
3. Take a physical base backup. Manager posts the approved count through HTTP **after** the
   backup, changing stock from 12 to 9 and appending a single `COUNT_ADJUST`. Record the exact
   stock, movement, count, command-journal and return IDs/values expected at the recovery target.
4. Commit the positive recovery marker, record the post-commit target LSN, commit a later
   negative marker, archive WAL and stop this run's source container.
5. Restore the chain into a second cluster. Verify the positive marker exists and the negative
   marker is absent. Compare the restored ORCA dataset exactly with the target snapshot.
6. Boot a scoped Nest HTTP application against the restored database using the recovered
   restricted app role. Replay the original post command and verify stock, movement IDs and
   operation records are unchanged. Verify both sellers see only their stock; unauthorized
   Staff/seller/unknown-session commands fail without effects. A changed payload using the same
   operation ID must conflict.
7. Execute another Staff upload/count → Manager review/post cycle after recovery, moving stock
   from 9 to 8. Replay that post and verify no extra effect. Reconcile each stock balance with
   its own inventory movements.
8. Independently restore chains with a required WAL segment missing and with a WAL file of the
   wrong size. Require the corresponding PostgreSQL recovery errors; unrelated setup failures
   cannot satisfy these negative cases.

`usableAt` and RTO end after the successful recovered application's essential checks finish.
Negative recovery experiments do not inflate application recovery time. RPO is measured against
the latest recovered marker timestamp; this is a local observation, not a production guarantee.

## Boundaries

The drill uses real Nest controllers, validation, authorization guards, inventory services,
transactions, migrations and PostgreSQL RLS. Session authentication is a synthetic test boundary;
the object-storage boundary is a local HTTP server with persisted checksum-verified bytes.
It does not certify production JWT/SSO, S3, the full application composition or external carriers.
The return header is historical fixture data, not a new execution of the returns workflow.

The local chain and application checks address RR-04; unique output directories address RR-10.
Off-host disaster recovery, encrypted backup transport, production scheduling/retention and
separate failure injections such as disk exhaustion remain deployment/acceptance work under T10.
Keep those items pending when reporting the local result.
