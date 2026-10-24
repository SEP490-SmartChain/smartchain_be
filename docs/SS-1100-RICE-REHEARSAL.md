# SS-1100 — connected rice receiving rehearsal

The SS-1099 fixture starts at a Seller declaration, with no physical stock. This
rehearsal exercises the connected service workflow rather than preloading a
completed receipt. It uses a new disposable PostgreSQL database and the real
restricted application and worker roles.

## Scenarios prepared before implementation

1. Submit 200 declared bags and check in as assigned Staff. Receiving, QC and
   stock remain distinct: declaration/arrival cannot manufacture inventory.
2. Count 200 bags with packaging lot and manufacture/expiry dates. Propose 190
   accepted bags and 10 quarantined bags for a damaged carton, backed by receipt
   and lot evidence. Require a discrepancy report and Manager approval.
3. Deny Staff approval and deny stock recognition before Manager approval.
   After approval, recognize 190 RECEIVING and 10 QUARANTINE bags. Neither is
   saleable before physical putaway.
4. Plan only the 190 accepted bags with the restricted worker. Assign the task,
   reject a wrong destination scan, confirm the real source/destination/SKU/lot
   scans, and conserve all 200 bags. Quarantined goods remain quarantined.
5. Replay approval/stock/planning/confirmation without duplicate movements,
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

ORCA_SRS_v1.2 section 14.5 also specifies HN/DN/HCM 60/50/90 suggestions, optional
AI reading packaging, and actual delivery through n8n. The single-warehouse
200-bag fixture verifies physical receiving and putaway conservation; it does
not prove those external/optional steps. Do not close SS-1098, SS-1100 or final
UAT solely because this integration test passes. Record provider, browser and
cross-owner review limitations separately.
