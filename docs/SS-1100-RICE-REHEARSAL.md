# SS-1100 — connected rice receiving rehearsal

The SS-1099 fixture starts at a Seller declaration, with no physical stock. This
rehearsal exercises the connected service workflow rather than preloading a
completed receipt. It uses a new disposable PostgreSQL database and the real
restricted application and worker roles.

## Scenarios prepared before implementation

1. With three active regional warehouses and 15 synthetic handed-over sales
   parcels in the preceding 30 days (30/25/45 units by destination region),
   request a suggestion for 200 bags. Require HN 60 / DN 50 / HCM 90 from the
   historical formula, not the configured fallback. Viewing/repeating the
   suggestion must preserve the Seller's draft and leave stock, reservations,
   forecasts and movements empty. This does not submit a three-warehouse ASN.
2. Submit 200 declared bags and check in as assigned Staff. Receiving, QC and
   stock remain distinct: declaration/arrival cannot manufacture inventory.
3. Count 200 bags with packaging lot and manufacture/expiry dates. Propose 190
   accepted bags and 10 quarantined bags for a damaged carton, backed by receipt
   and lot evidence. Require a discrepancy report and Manager approval.
4. Deny Staff approval and deny stock recognition before Manager approval.
   After approval, recognize 190 RECEIVING and 10 QUARANTINE bags. Neither is
   saleable before physical putaway.
5. Plan only the 190 accepted bags with the restricted worker. Assign the task,
   reject a wrong destination scan, confirm the real source/destination/SKU/lot
   scans, and conserve all 200 bags. Quarantined goods remain quarantined.
6. Replay approval/stock/planning/confirmation without duplicate movements,
   tasks or notifications. Verify the Seller sees its pending receipt notice
   containing the damaged-goods outcome, without claiming an external send.

## Run

```sh
node scripts/run-rice-demo.mjs --rehearse
```

The runner creates and disposes its own database. `--keep` retains a fresh draft
for manual UI work and cannot be combined with `--rehearse`. Existing database
URLs and project `.env` files are not used to select the test database.

Storage I/O in the service integration test is a test double, as in the existing
receipt suites. A separate local HTTP/UI rehearsal verifies real presign, PUT
and checksum confirmation with disposable MinIO. Synthetic images are clearly
marked as test material, never physical shipment evidence.

## Acceptance boundary

ORCA_SRS_v1.2 section 14.5 also specifies optional AI reading packaging and actual
delivery through n8n. The regional scenario verifies the real read model and
historical formula; the historical parcel rows are synthetic fixture inputs,
not proof of outbound fulfillment. The physical scenario still receives all
200 bags at the original HN fixture warehouse. It does not implement the full
three-warehouse Seller decision or the section's DN receiving narrative.
External notification delivery, live AI, the complete browser journey and
cross-owner review remain separate acceptance. Do not close SS-1098, SS-1100 or
final UAT solely because these integration tests pass.

## Verification recorded on 2026-10-25

`node scripts/run-rice-demo.mjs --rehearse` passed both restricted PostgreSQL
scenarios on a newly created database. The formula returned 60/50/90 using the
default minimum-history configuration and no fallback override. A repeated read
left the ASN DRAFT at version 1 with its original 200-bag declaration; no stock,
reservation, forecast or inventory movement was created. The subsequent
approval/QC/putaway scenario still conserved 190 SELLABLE + 10 QUARANTINE bags.
The unmarked and wrong-database seed guards also passed. No project database or
runtime business logic was changed.
