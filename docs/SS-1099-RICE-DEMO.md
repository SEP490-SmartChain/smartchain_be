# SS-1099 — 200-bag rice fixture for Screen 1

Scope: synthetic sample data for SS-1098. This fixture prepares a Seller ASN
draft and empty warehouse locations. SS-1100 owns the full receiving/QC/putaway
rehearsal; fixture creation does not prove that workflow or final UAT.

## Acceptance scenarios

1. Only the dedicated `orca_ss1099_test` database with the exact
   `orca:ss1099:disposable` database comment can accept the seed. Missing marker
   or a different database is rejected before any fixture row is written.
2. One active Seller, Owner and Seller Staff; one platform warehouse, assigned
   Manager and Warehouse Staff; RECEIVING/QUARANTINE/STORAGE locations; one
   expiry-tracked 5 kg rice SKU and a DRAFT declaring 200 bags.
3. A bag measures 40×25×8 cm: 0.008 m³. The full delivery is 1,000 kg / 1.6 m³.
   Receiving and storage bins each accommodate all 200 bags (1,500 kg / 3 m³).
4. Dates use the fixture's original Vietnam business date, with 180-day shelf
   life. A rerun preserves IDs, declarations, dates and any later workflow state.
5. Seeding never creates physical lots, counts, receipts, stock, movements,
   payments, reservations, putaway tasks or completed QC.
6. Real restricted-role PostgreSQL checks: Owner can read the draft, another
   Seller cannot; Warehouse Staff cannot mutate it. Normal ASN service submission creates
   labels, not stock; only assigned Warehouse Staff can check in. Arrival still
   has no recorded physical quantities or sellable stock.

The zero-fee CUSTOM contract and password-bearing accounts are explicit local
test fixtures, not a real agreement, signature, payment or commercial activation
acceptance. No trigger or RLS policy is disabled.

## Run

From the BE root with Node and Docker available:

```sh
node scripts/run-rice-demo.mjs
# Da Nang on a new disposable database:
node scripts/run-rice-demo.mjs --site=DN
```

The runner creates a new memory-limited PostgreSQL 16 container on an ephemeral
loopback port, replays the unchanged migrations, provisions the existing
restricted app role, verifies seed safety and repeatability, and runs the
restricted-role fixture integration suite through Nx. The container is removed
on completion or failure. It does not load `.env` or accept an existing DB URL.

For an interactive local rehearsal, `node scripts/run-rice-demo.mjs --keep`
creates the same fresh fixture and retains that new container without advancing
the draft. It writes a mode-0600 local connection manifest under `.nx/` and prints
its path. Use its restricted application/worker connections for the API/worker;
never use the owner connection as runtime. Remove only the printed disposable
container after the rehearsal. No existing container or project DB is reset.
Add `--site=DN` to retain a Da Nang draft. `HN` is the default; other values,
duplicate site arguments and `--keep --rehearse` are rejected. A retained fixture
cannot be moved to another site by reseeding. If manually applying the SQL to a
DN fixture, set `orca.ss1099_site='DN'` in the same psql session first. The
site/code/region/province assertions must use the same setting.

## Sample to present

- Seller `ss1099-rice-demo`; Owner `rice-owner@ss1099.example.test`;
  Seller Staff `rice-seller-staff@ss1099.example.test`.
- Warehouse `SS1099-HN` (default) or `SS1099-DN` (`--site=DN`);
  Manager `rice-manager@ss1099.example.test`;
  Warehouse Staff `rice-whstaff@ss1099.example.test`.
- Local-only account password: `Demo@123456`.
- SKU/barcode `SS1099-RICE-5KG`; ASN `SS1099-RICE-200` (DRAFT).
- Declared lot `SS1099-RICE-LOT`; 20 declared cartons, 10 bags per carton for
  narration. Actual carton and bag counts must be observed and entered afresh.
- Receiving scan `SS1099-RCV-01`; storage `SS1099-ST-01` / `SS1099-ST-02`;
  quarantine `SS1099-QC-01`.

Expected next steps: Seller checks/edits/submits → Staff scans the carton label
and confirms arrival → physical evidence/counts/dates → Staff QC → Manager
review → recognition into RECEIVING → planned/assigned putaway → physical scans
and confirmation. Only the last stock movement can make accepted units SELLABLE.

The SQL file can also be applied by an operator to a newly created, correctly
marked disposable database after migrations/bootstrap. It fails on all other
targets and never cleans up or overwrites existing operational evidence.

## Verification recorded on 2026-10-24

- Dedicated PostgreSQL 16: unmarked and wrong-database guards rejected the seed;
  two consecutive seeds passed the SQL assertions. Three restricted-role
  integration tests passed, including foreign-Seller denial, role isolation,
  submission/arrival and preservation of progressed evidence on reseed.
- `npm run check:local` passed lint/test/build/runtime checks for 20 projects.
- Browser smoke on FE develop `5fef1c4` with the real API on BE develop
  `fa4a618` and disposable PostgreSQL/Redis/Mongo: Owner signed in, saw the
  200-bag DRAFT with declared lot/expiry and zero actual/QC quantities, submitted
  it and received 20 carton labels. Assigned Warehouse Staff signed in, saw the
  submitted ASN in the correct warehouse and confirmed arrival. The count/QC
  form remained empty; stock and billable-event counts remained zero.
- This browser smoke stopped at arrival. Physical receiving/QC/putaway,
  accounting acceptance, peer review and final UAT are outside SS-1099 and are
  not claimed complete by this fixture.
