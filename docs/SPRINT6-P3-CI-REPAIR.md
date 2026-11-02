# P3 CI repair — 02/11/2026

PR #162 at `be19501` passed the affected TypeScript/lint/test/build step and
PostgreSQL integration tests, then failed the separate `db:rls` replay.
The replay applied November migrations before the October schema expansion,
so `return_orders` did not exist. Both fresh/legacy and historical intake upgrade
runners now use fixed timestamp boundaries and replay every later migration in
order. The shipping fixture clears its previous Ops booking context before
owner-only return setup; application guards and provenance assertions remain.

The same CI run reported production dependency vulnerabilities. Fixes:

- `follow-redirects` override 1.16.1 → 1.16.2, as specified by
  [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p).
- Joi minimum 18.3.1, as specified by
  [GHSA-4528-x5fx-h6hg](https://github.com/advisories/GHSA-4528-x5fx-h6hg).
- Use minimatch 11.0.4 only for readdir-glob 1.1.3,
  closing [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249).
  Remove the legacy glob 7 archive dependency paths using an ExcelJS-scoped
  Unzipper 0.12.5 override and the archiver-utils overrides below.
  ExcelJS remains 4.4.0 and Archiver remains 5.3.2. These are
  targeted transitive compatibility exceptions needed to fix the audit findings;
  Archiver retains support for ExcelJS's custom stream and Unzipper retains Parse.
  Stream-writer XLSX round-trip tests check document stream/buffer readers,
  shared/inline strings, Unicode and exact decimal strings, in addition to the
  order workbook import/export tests. The minimatch
  override does not replace versions used directly by other tools.
- Archiver-utils 2.1.0 and 3.0.4 use glob 14.0.3, addressing the AbortSignal traversal
  issue in [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4)
  while keeping the glob.sync API its caller uses.

Audit script, advisory allowlist, Trivy severity, RLS controls, CI workflow and
commit/push hooks are unchanged. No project database migration is required by
this CI repair. Local and GitHub run results are recorded in the verification
handoff outside the repositories.

The separate ExcelJS streaming `WorkbookReader` has an upstream Node 22 race
([exceljs/exceljs#3064](https://github.com/exceljs/exceljs/issues/3064)), also
reported with its original Unzipper 0.10.14 dependency. The application uses
document `Workbook.xlsx.load` rather than that reader. The compatibility tests
cover the document APIs and stream writer; this repair does not claim to fix the
unused upstream streaming reader.
