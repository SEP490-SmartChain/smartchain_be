# ORCA contract rev2 and signNow verification — 2026-10-13

The master supplier contract was rewritten against `C:\Users\LENOVO\Downloads\Report3_Software Requirement Specification (3).docx`, cross-checked with Report 1/2 and the ORCA traceability/billing baseline. The original rev1 file was preserved. The editable rev2 master has 19 articles and four annexes; native signNow rendering has 29 pages. All native pages were visually inspected. Pale yellow highlights identify values that the parties must complete, rather than decoration or agreed defaults.

Basic and Standard share standard terms with a frozen plan-specific annex. Enterprise uses negotiated external signed evidence and Admin confirmation. Disposal requires specific consent or an explicitly scoped expired/recalled-lot policy; silence, debt, reservation expiry and termination do not grant disposal authority. The contract distinguishes cancellation, physical stock confirmation, returns, carrier uncertainty, COD remittance, fee/deposit obligations and final settlement.

## Draft template and compatibility

- Reviewed new template: `7cdb22628dfb4f1db9f234e2a403f78ff3510322`.
- Mode: `EXISTING_FIELDS`; role: `Role 1`; one required Seller Owner signature.
- Thirty pages: 29-page master plus one commercial snapshot page, inserted before Annex 01.
- Signature: zero-based page 15, x310/y382, width175/height35. Eleven commercial fields: zero-based page 16.
- Provider original PDF SHA-256: `3ee374c0e68a613edea709326fbbca45a3aa7b4b59eeb41abfa96e15ce67fd7c`.
- Status: **DRAFT TEST ONLY**. Identity, legal authority, all commercial choices and annexes need completion and review before use with real customers. Removing the test label alone is insufficient.

The existing 16-page original hash/layout guard remains unchanged. Existing agreements, signatures and audit evidence were not overwritten. New test agreements were published only in disposable `ss990_test`; no production catalog or database was touched. Provider copies have different original bytes, so copy bytes must not be assumed identical to template bytes. Prepared/signed evidence uses its own immutable hash.

## Code behavior

The provider adapter rejects duplicate names/IDs, foreign roles, unusable pages and non-finite/zero field geometry. Standard publication rejects Enterprise before provider/storage side effects. Verification rejects extra text fields, missing required signatures and unrelated signature-history field IDs. Only actual signing events count; a signature deletion event is not acceptance evidence.

A live provider check showed that unfulfilled `prefilled_text` fields are omitted from collapsed pre-sign PDFs. The adapter now also renders the same frozen values as sender text elements. New intents hash `pdfTextSnapshot: true`; the worker requires rendered values to match locked recipient fields before invitation, reconciliation and acceptance. A replay of a successful preparation does not append duplicate text elements. Conflicting/partial rendered values stop for review. Legacy intents without the flag retain their original verification contract.

Frontend defaults to the prepared-field template mode, offers Basic/Standard for standard publication, retains the legacy layout option, and clears standard-agreement selection after creating Enterprise. No signing URL or provider secret is persisted or exposed in the source.

## Files changed

| Files                                                                                                                                       | Purpose                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/billing/src/lib/adapters/signnow.adapter.ts`, `ports/signnow.port.ts`                                                             | Validate field roles/layout and render the frozen commercial values in the pre-sign PDF |
| `packages/billing/src/lib/services/signing-verification.service.ts`, `seller-contract.service.ts`                                           | Pin new snapshot policy, verify exact commercial fields and actual signature events     |
| `packages/billing/src/lib/services/plan-catalog.service.ts`, `dto/commercial.dto.ts`                                                        | Restrict standard publication to Basic/Standard and document the API boundary           |
| `packages/billing/src/lib/adapters/signnow.adapter.spec.ts`, `signnow-http.client.spec.ts`                                                  | Provider protocol, layout, transport/privacy, rendered snapshot and retry regressions   |
| `packages/billing/src/lib/services/signing-verification.service.spec.ts`, `custom-contract.service.spec.ts`, `plan-catalog.service.spec.ts` | Signature proof, Enterprise authorization/evidence and publication regressions          |
| `packages/billing/README.md`, `docs/ORCA-CONTRACT-REV2-VERIFICATION.md`                                                                     | Template operation, compatibility, commands and actual verification limits              |
| Frontend `src/features/tenants/components/CommercialPlanAdmin.tsx`                                                                          | Prepared-mode default, standard-only selection and clear Enterprise inherited agreement |

## Checks run and results

| Check                                               | Actual result                                                                                                                                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Old-code billing regression                         | Thirteen failures reproduced; fixed without skipped/loosened assertions                                                                                                                                            |
| Final billing suites                                | Eleven suites, 174 tests passed, no skips                                                                                                                                                                          |
| Backend `npm.cmd run check:local`                   | Passed for twenty projects / sixty tasks; 48 tasks used valid Nx cache                                                                                                                                             |
| API suite within backend gate                       | 571 passed, nine environment-dependent tests skipped; skips are not integration evidence                                                                                                                           |
| PostgreSQL 16 disposable SQL runner                 | Passed fresh/legacy migration, RLS, financial, provenance and concurrency checks; container had no network or project DB URL                                                                                       |
| Frontend `tsc --noEmit`, lint, format, tests, build | Passed; 419 tests, no skips; lint retained existing warnings                                                                                                                                                       |
| Live signNow adapter, Basic and Standard            | Thirty pages, eleven locked/rendered values, one required signature, reviewed template origin, preparation retry without duplication                                                                               |
| Actual ORCA HTTP, Basic and Standard                | New draft versions; stable signing-intent replay; foreign seller denied; private prepared PDF contains frozen values; embedded HTTPS link validated; signed PDF unavailable before signing                         |
| Enterprise HTTP with synthetic evidence             | Standard publication denied; inquiry replay/conflict; missing evidence denied; Admin confirmation and invoice once; fee alone did not activate; fee+deposit activated once; receipt replay did not duplicate money |
| Lifecycle HTTP with synthetic money                 | Surplus did not lift suspension; explicit Admin restoration worked; closeout refused unsettled deposit/operating balances                                                                                          |
| Browser, Admin                                      | Desktop/mobile, prepared-mode default, standard-only dropdown, legacy mode retained; Enterprise creation did not inherit a standard agreement                                                                      |
| Browser, Owner Basic/Standard                       | Thirty-page PDF modal, commercial page 17, one canvas, blocked-popup fallback, mobile; no signature applied                                                                                                        |

## Limits and operation

Actual human signing has not been performed by this task. No human legal signature, real bank transfer, real refund or email invitation was performed. Enterprise evidence and bank receipts above were explicitly synthetic fixtures in a disposable database; they are not proof of a valid legal agreement or real settlement.

Integration suites skipped by the repository gate were not represented as passed. The SQL runner and selected live HTTP/browser checks give separate, bounded evidence. A full real signNow completion/audit download, production signing identities, real SePay/carrier events and project deployment remain outside this verification. Existing SS-990 dependency boundaries (recurring invoicing, final settlement/refunds and physical fulfillment consumers) remain as recorded in `SS-990-IMPLEMENTATION-STATUS.md`.

Implementation was developed in the attached `orca-contract-rev2` worktree and copied into the shared backend only after checks of unchanged destination files. Unrelated ERD/generator files, demo SQL and the frontend staff-assignment edit were preserved. This task did not commit or push changes.

## Demo seller with a free plan choice

On 2026-10-13 the user confirmed this is for a thesis demo/testing and requested one Seller that lists both plans without selecting a plan first. Seeded `orca-demo-choose-plan` / `orca.demo.owner@example.test` only in `ss990_test`, with an active, verified synthetic Seller Owner and no current contract/signing request. The password is a disposable test credential supplied to the user, not a project/production credential.

An actual browser login passed: Basic and Standard were both selectable; each draft terms PDF had 30 pages; mobile did not overflow. Reading both PDFs created zero contracts or signing requests. The user must choose the plan and apply the signature.

The provider metadata currently reports a 500-request API budget. Historical test intents had stopped with SIGNNOW_REQUEST_REJECTED while their provider documents still had pending invitations; the historical HTTP status was not retained, so the exact past cause is not asserted. Added explicit HTTP429 handling: reads remain retryable, mutations retain uncertain outcomes and do not blindly repeat creates. Pending fallback polling now waits two minutes and clears recovered errors; callback hints still trigger fresh verification. New transport/polling tests and the complete backend gate passed: 174 billing tests / 20 projects / 60 tasks. The old failed records were preserved, not forged as successful.

The read-only headless probe of the external signing page timed out; this does not demonstrate a completed human signing session. At the time of that earlier check, the demo seller had not been preselected or signed; subsequent human actions are not overwritten.

## Rev3 demo follow-up on 2026-10-13

The user confirmed demo/thesis testing and Basic at **7,000,000 VND/month**. The final clarification is: every new Owner sees the same two globally published plans; once a current personal contract exists, hide the choices. No plan or agreement is preassigned to a new Seller. Historical fees, agreements, prepared provider copies and signed evidence remain unchanged.

The new `ORCA_Hop_dong_dich_vu_demo_rev3.docx` preserves 19 articles and four annexes, fills the common demo choices, removes bracket placeholders, unchecked options and repeated paper signature blocks, and explicitly labels provider identity, warehouse/SLA and payments as simulated. LibreOffice rendering was unavailable (`soffice.exe` missing); signNow's native DOCX conversion produced 28 pages. All common pages were visually inspected. Two electronic confirmation pages make the signable template 30 pages.

Final template: `5168a0b8e4034691a7aa55b16aadd6ac739059ff`, original SHA-256 `3e304a77277499183a94e687d26d074247c35ba132c30f22458e8f339c835799`, `BUSINESS_PROFILE_V1`, 21 locked text fields and one required Owner signature. Earlier rev2 templates and intermediate rev3 provider documents were preserved. Only this final template was published as `ORCA-BASIC-DEMO-V3` and `ORCA-STANDARD-DEMO-V3` in `ss990_test`.

Owner preparation uses an RHF/Zod form for the contracting party's legal name, address, optional registration number, representative/title, authority basis and phone, plus explicit terms review. Server validation and an immutable hashed snapshot freeze these declarations; authenticated email, tenant, roles and price remain server controlled. Replaying a different profile with the same operation UUID conflicts. Legacy modes/requests keep their previous mapping. Sender text wraps at bounded lengths in the reviewed geometry; the 150-character name, 250-character address and 200-character authority test rendered without overflow. The two tariff version references are visible in the prepared PDF.

UI titles now use “Hợp đồng dịch vụ ORCA — Gói Basic/Standard”; technical version references appear as secondary information. “Hạn mức công nợ dịch vụ” explains permitted unpaid service balance separately from fee and deposit. Both amounts are visible before choosing. Sample and prepared PDF dialogs have distinct names/instructions. Closing the sample PDF preserves the preparation form; current contracts hide both plan choices, including mobile and loading transitions.

Validation actually completed:

- Backend `npm.cmd run check:local`: 20 projects / 60 tasks passed, 48 cache hits; billing **204 tests / 13 suites passed**. API retains 571 passing tests and nine environment-dependent skips; other optional integration skips are not passing evidence. Log `be-rev3-final-gate.log`.
- Frontend `npm.cmd exec -- tsc --noEmit`, lint, format check, tests and build passed. **421 tests passed, no skips**; 23 pre-existing lint warnings remain. Logs `fe-rev3-*.log`.
- Actual HTTP/provider checks for Basic 7M and Standard 12M passed: shared agreement IDs across three Owners, no-profile denial, nested tenant forgery rejection, stable intent replay, changed-profile conflict, foreign-Seller denial, frozen fee summary, 30-page private prepared PDFs, validated embedded HTTPS signing links and unsigned-evidence denial. No signature or payment was applied. State `rev3-api-state.json` and prepared PDF QA remain private in Temp.
- Actual isolated-browser checks passed: fresh Owner sees two plans, Basic 7M, consent required before any signing POST, sample PDF 30 pages, PDF close retains entered form, friendly contract/PDF names, choices hidden after personal preparation for both QA Owners, and 390px mobile without horizontal overflow. The human's new account received **zero signing mutations**. Script `rev3_ui_checks.cjs`.
- Fresh account `orca.demo.new@example.test` was seeded with verified Owner identity and no selected plan/contract/request. Two additional QA accounts were used for automated preparation. Only the disposable PostgreSQL instance on port 5435 was accessed; project/production DBs and project `.env` were untouched.

Additional owned files: business-profile helper/spec, SellerContract service spec, commercial response/domain/DTO/catalog/snapshot mapping, tenant preparation form/schema, API/hook/preview/onboarding components, translations and signing tests. Existing unrelated ERD/generator/SQL and PlatformStaffAssignments changes were preserved. Shared backend source matches the tested managed worktree. No commit or push was performed.

Remaining limits: the human must complete the final electronic signature; audited completion and the resulting invoice/activation for these new requests are not claimed tested. No real money, mail invites, production carrier/SePay flow or commercial warehouse readiness was exercised. The existing Enterprise synthetic offline-evidence/payment tests remain valid for their unchanged branch; this follow-up did not repeat them. Test service/freight versions do not establish real operational fee coverage.

## Human rev3 signing completion — 2026-10-13

The human completed the rev3 Basic signature. The provider invitation was fulfilled and history contained `added_signature` for the exact signer. The filled required signature field exposed `field_id` / `field_request_id` used by history; its template `id` was different. The adapter now maps this document-bound audit ID, validates its format and rejects duplicate audit IDs. Existing signer, role, frozen-text, required-signature, history and private-evidence checks remain enabled. Three new tests failed against the old adapter and all 31 adapter tests passed after the fix.

Switching from SS-1302 had left a generated Prisma Client from that schema. Regenerating the SS-990 client and restarting API/worker resolved the relation/model mismatch. Only the exact failed signing outbox event in disposable `ss990_test` was retried; its five prior attempts were retained. No contract, signature or payment result was edited to manufacture success.

Fresh worker/database reads and the ORCA browser reported **ACCEPTED / COMPLETED**, persisted PDF/audit hashes and exactly one onboarding invoice: **10,000,000 VND** (7,000,000 initial fee + 3,000,000 deposit), paid **0 VND**, due **2026-10-20**. The browser automatically closed the signing view and displayed verified completion and the invoice. Activation/payment for this contract remain pending; no real transfer or test receipt was applied.

HTTP, localhost and IP-address frontend origins now use the separate signing window to avoid public-to-local iframe return blocking. Public HTTPS origins retain embedding. Return navigation still cannot accept a contract or post money; worker/provider verification remains authoritative. Environment examples and [team setup](SS-990-LOCAL-SETUP.md) contain placeholders and the reviewed demo template ID, never the access token.
