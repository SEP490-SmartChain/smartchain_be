# SS-1294 — Settlement ingestion benchmark (NFR-11), 22/10/2026

NFR-11 target: one million settlement rows in under ten minutes with peak process memory below
200 MB. This file records what was measured, how to repeat it, and what is **not** yet proven.

## How to repeat

```bash
npm run ops:build
node dist/scripts/settlement-benchmark.cjs generate tmp/settlement-1m.csv 1000000 1000
node dist/scripts/settlement-benchmark.cjs ingest tmp/settlement-1m.csv
```

Database stage (disposable PostgreSQL 15, no network, synthetic rows only):

```bash
docker run --rm --network none --env ORCA_DISPOSABLE_DB=1 --env ORCA_RECON_BENCH_ROWS=1000000 \
  --mount type=bind,source="$PWD",target=/repo,readonly --entrypoint sh postgres:15-alpine \
  /repo/packages/db/prisma/tests/run-postgres.sh
```

`tmp/` is git-ignored; the generated file contains no real carrier, seller or buyer data.

## Results (Windows 11, Node v22.23.3, Docker Desktop postgres:15-alpine; branch SS-1288)

| Stage                                                                                 | Rows      | Elapsed | Memory               |
| ------------------------------------------------------------------------------------- | --------- | ------- | -------------------- |
| Read 1 MB ranges, validate, classify freight/COD, build chunk JSON (in-process)       | 1,000,000 | 6.9 s   | peak RSS 115 MB      |
| `orca_recon_store_chunk`, 1,000-row chunks, worker role, one DO block (database only) | 1,000,000 | 208.5 s | n/a (server process) |
| Generated file size                                                                   | 1,000,000 | —       | 50.7 MB              |

1,000 rows (1 per 1,000) were malformed on purpose and stored as `INVALID` evidence. The records
table for the benchmark batch was 550 MB.

## Remaining limits before deployment claims

- The pipeline benchmark below measures the real `SettlementIngestService` with local disk-backed
  byte ranges, not S3/MinIO network latency.
- The worker runs by itself with a 64 MB Node heap cap; the full production worker container also
  loads other modules. Measure that deployment's baseline before setting production `NODE_OPTIONS`.
- Results are from a developer laptop. Repeat on the target host before making a deployment SLA claim.

## End-to-end worker pipeline — 22/10/2026 (continuation)

`node dist/scripts/settlement-benchmark.cjs pipeline <file>` (with `BENCH_OWNER_URL` /
`BENCH_WORKER_URL` pointing to a loopback disposable database built from the migrations and
`scripts/sql/00-rls-bootstrap.sql`) runs the real `SettlementIngestService`: Prisma as
`orca_worker_app`, byte-range reads through `SettlementFileStorage`, lookup, classification and
`orca_recon_store_chunk`, one transaction per 1,000 rows. The owner client is disconnected before
measuring so only the worker's Prisma engine is in the process.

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

Still excluded: S3/MinIO network latency and the full worker container baseline.

## Verification rerun — 27/10/2026

Disposable PostgreSQL 15 run of `packages/db/prisma/tests/run-postgres.sh` with
`ORCA_RECON_BENCH_ROWS=1000000` completed successfully. The database stage stored 1,000,000 rows
in 569,727 ms (9m29.7s), table size 550 MB, capped to 1 CPU and 1.5 GB RAM. A 100,000-row run took
54,636 ms (55 MB). The run used `--network none`, a read-only repository mount, and auto-removal.
The database-only stage completed under ten minutes but close to the limit. An earlier unbounded
attempt on this branch ran for more than 13 hours and was stopped; the capped repeat succeeded.
The separate real-worker pipeline measurement below is the end-to-end evidence for NFR-11.

## Real worker pipeline verification — 27/10/2026

The current `SettlementIngestService` pipeline ran against a fresh disposable PostgreSQL 15 database
and a generated 50,671,993-byte synthetic CSV (1,000,000 rows, 1,000 malformed). With
`NODE_OPTIONS=--max-old-space-size=64`, it stored 1,000,000 rows exactly once in 1,000 chunks in
424,395 ms (7m04.4s), 2,356 rows/s; baseline RSS 145 MB, peak RSS 159 MB, peak heap 40 MB. Exit code 0. DB container was capped to 1 CPU / 1.5 GB and auto-removed; the synthetic CSV was deleted in
cleanup. This meets NFR-11 for the disk-backed worker pipeline; S3/MinIO latency and production
worker container baseline remain excluded. The separate database-only 1M stage took 569,727 ms
(9m29.7s).
