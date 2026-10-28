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

The Da Nang acceptance scenario uses `--site=DN` on a newly created database:
the assigned warehouse, ASN, receipt, bins and physical movements must belong
to the Da Nang fixture. The regional formula must still return HN 60 / DN 50 /
HCM 90, independently of the receiving site. The Seller's 200-bag declaration is
its explicit final choice; the suggestion must not silently replace it with 50.
Default `HN` behavior remains available. Invalid or conflicting site selections
must be refused before fixture writes; reseeding cannot move a progressed ASN
to another city.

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
not proof of outbound fulfillment. The physical scenario can now receive all
200 bags at HN or DN, selected when creating the fixture. It does not submit
three physical ASNs automatically; the Seller still owns the final choice.
External mailbox delivery, live AI, browser file-picker verification and
cross-owner review remain separate acceptance. Do not close final UAT solely
because these local tests pass.

## Verification recorded on 2026-10-25

`node scripts/run-rice-demo.mjs --rehearse` passed both restricted PostgreSQL
scenarios on a newly created database. The formula returned 60/50/90 using the
default minimum-history configuration and no fallback override. A repeated read
left the ASN DRAFT at version 1 with its original 200-bag declaration; no stock,
reservation, forecast or inventory movement was created. The subsequent
approval/QC/putaway scenario still conserved 190 SELLABLE + 10 QUARANTINE bags.
The unmarked and wrong-database seed guards also passed. No project database or
runtime business logic was changed.

## Verification recorded on 2026-10-26

- DN fixture: all three restricted-role fixture/RLS/reseed tests passed.
  DN and default HN connected rehearsals each passed both scenarios. The SQL
  rejects changing an existing fixture's site before writing any fixture data.
- A fresh DN database was exercised through FE develop `1c3bd90` and the real
  API on the SS-1100 branch. Owner viewed the actual 60/50/90 suggestion, kept
  its explicit 200-bag DN declaration and submitted it. Staff checked in,
  counted 200, entered packaging lot/manufacture/expiry dates, recorded 190
  accepted + 10 damaged/quarantined and submitted the discrepancy. Manager
  approved and confirmed 20 physical cartons.
- Synthetic session/lot images passed real MinIO presign, PUT and SHA-256
  confirmation through the local HTTP API. Browser selection of a local file
  was not exercised because extension file access is unavailable; this is not
  a claim that the file-picker path passed.
- Staff recognized 190 RECEIVING + 10 QUARANTINE, the restricted planning
  service created one task, a wrong destination scan was denied, and correct
  source/destination/SKU/lot scans moved 190 to SELLABLE in DN. Ten remained in
  QUARANTINE. No stock was injected to prepare this journey.
- `asn-notification.public-api.spec.mjs` passed on the actual n8n 2.38.7
  runtime using the real API and database notice, not the fake API used by the
  isolated runtime regression suite. SMTP accepted exactly one message at a
  local sink; the notice became DELIVERED. Re-executing the poll sent no second
  email, left its payload unchanged and did not change inventory. This proves
  local SMTP acknowledgement, not arrival in an external mailbox.
- `npm run check:local` passed without Nx cache: formatting, lint/build/runtime
  checks for 20 projects and tests for 19 projects. DB-dependent suites in that
  generic gate were skipped because no DB URL was supplied; the DN 3-test and
  HN/DN 2-test PostgreSQL runs above were executed separately. Four workflow
  regression tests passed. The opt-in edge guard also refused absent tokens
  and database credentials before HTTP access. No FE source change was needed;
  browser console recorded no errors during the demonstrated journey.

The public-API edge test is explicitly opt-in and skipped by ordinary Node test
discovery. See the n8n README for its isolated launch conditions. It must never
be pointed at a project or production database/API.
