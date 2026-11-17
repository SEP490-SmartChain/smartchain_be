# SS-1321 — P2 acceptance trace and review handoff

Prepared by Lợi Phan, 26 October 2026. This is an implementation/evidence index,
not a peer approval, final UAT signature or a claim that the whole project is Done.
RP3 function IDs, Report 1 feature IDs and WBS use-case IDs are separate namespaces.
One feature can map to several functions and several unit-tested methods.

Working sources: [SRS manifest](SRS-SOURCE-MANIFEST.json),
[baseline trace](ORCA-SRS-TRACEABILITY.md), RP3 local snapshot sections 3.7–3.9,
3.11.6 and 3.12. Formal report approval has not been independently verified.
The table below is limited to P2 work, not a complete 165-UC project certification.
The current integrated source is BE `771a8f6` / FE `ff3e04a` on 27 October.
Merged source and disposable acceptance are recorded separately from deployment.
The original 26 October baseline was BE `3bbd66e` / FE `609a6b6`.

## Requirement → implementation → verification

| Jira             | RP3 function / Report 1 feature           | WBS UC and BR                                 | Implementation entry / contract                                                                                                                                                                                             | Verification evidence and boundary                                                                                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SS-1057          | FU-17 / FE-05                             | UC-18–20; BR-02/03/14                         | [Warehouse controller](../apps/api/src/app/warehouse/warehouse.controller.ts); catalog warehouse service/repositories                                                                                                       | Warehouse unit/HTTP and restricted repository/operations tests. Admin creates/status; assigned Manager operating edits. FE `sprint3-warehouse`, `warehouse-hours`, `loipt-warehouse-coverage`.                                                                                                         |
| SS-1057          | FU-18 / FE-05/06                          | UC-21–24; BR-02/03/14                         | [Layout controller](../apps/api/src/app/warehouse/warehouse-layout.controller.ts); catalog layout domain; [3D contract](SS-1057-WAREHOUSE-3D-LAYOUT.md)                                                                     | Layout/visual-layout unit, HTTP and restricted PostgreSQL tests. Bin seller/capacity/active guards; printed code resolves a bin. Schematic coordinates never move stock.                                                                                                                               |
| SS-1305          | FU-19, FU-17 / FE-05                      | UC-19/25; BR-14/21                            | [Calendar contract](SS-1305-WAREHOUSE-CALENDAR.md); `prisma-warehouse-calendar.integration.spec.ts`                                                                                                                         | Calendar17/allocation 48 restricted integration tests passed on 27 October. PR153 merged with 7/7 checks. P2 Done with explicit owner-only review; P5 deadline/history/SLA alerts remain with SS-1266’s owner. See current acceptance.                                                                 |
| SS-1051          | FU-23 plus initial setup FU-07 / FE-07/08 | UC-26–30; BR-05/06/08/38                      | [Product controller](../apps/api/src/app/catalog/products.controller.ts); catalog SKU lifecycle repository                                                                                                                  | SKU lifecycle/product unit and integration tests; FE `product-catalog`, `sprint3-sku`, `loipt-sku-coverage`. Owner writes own seller data; lot/expiry flags are not physical stock.                                                                                                                    |
| SS-1063          | FU-20, FU-07/08 / FE-09                   | UC-31–36; BR-05/10/38/55                      | [ASN controller](../apps/api/src/app/inbound/asn.controller.ts); inventory ASN service/repository; [regional rehearsal](SS-1100-RICE-REHEARSAL.md)                                                                          | ASN unit/HTTP/repository tests; FE `asn-api`. Create/submit/cancel/version/idempotency; suggestion is advisory and does not submit or add stock.                                                                                                                                                       |
| SS-1070          | FU-21 / FE-10/11                          | UC-37–41; BR-05/06/10/11                      | [Warehouse ASN controller](../apps/api/src/app/inbound/warehouse-asns.controller.ts); receipt count/evidence/inspection/discrepancy/review/stock services                                                                   | Receipt PostgreSQL suites and matching HTTP/FE contract tests. Staff operation and Manager approval are separate; actual accepted/quarantine totals preserve count.                                                                                                                                    |
| SS-1076, SS-1304 | FU-22 / FE-12                             | UC-42–44; BR-03/04/11/14                      | [Putaway controller](../apps/api/src/app/inbound/putaway.controller.ts); inventory planning/confirmation/bin-relocation                                                                                                     | Complete planning/confirmation 69 integration tests and 68 related FE cases passed on 27 October. Wrong scan, scope, occupancy/capacity, quantity conservation and replay checked. SS-1304 Done under the explicit owner-only review exception.                                                        |
| SS-1080          | FU-41, FU-35 / FE-24/28/35                | UC-76/96/97; BR-25/42/43                      | [Rule lifecycle](SS-1084-RULE-CONFIGURATION.md); [evaluator](SS-1085-RULE-EVALUATOR.md); rules service/cache/repository; FE rules builder                                                                                   | Rules unit and restricted PostgreSQL suites. Seller exceptions precede global; priority then stable ID; immutable versions, live grants, draft/publish distinction. Admin + Ops configuration follows the user's recorded policy decision.                                                             |
| SS-1088/1089     | FU-42, FU-35 / FE-28/35                   | UC-77/98; BR-13–16/25/50/54 and carrier rules | [Simulator contract](SS-1089-RULE-SIMULATOR.md); synthetic projections in [BE PR151](https://github.com/SEP490-SmartChain/smartchain_be/pull/151) and [FE PR89](https://github.com/SEP490-SmartChain/smartchain_fe/pull/89) | BE PR151 / FE PR89 merged. Real React/API smoke verified split 6/4, COD 80k/40k, no-partial BACKORDER, expiry/role denial, fallback and stale-result invalidation. Snapshot simulation remains read-only and distinct from mutating allocation.                                                        |
| SS-1093          | Optional FU-72 / RP2 extension            | UC-158                                        | [AI gateway](SS-1094-AI-GATEWAY.md); receipt packaging assistance                                                                                                                                                           | Gateway/DTO/quota/RLS/human-acceptance tests exist. A fake provider or local contract test is not live AI accuracy evidence. Real-provider dataset acceptance remains separate.                                                                                                                        |
| SS-1098/1100     | Cross-flow rehearsal / FE-09/10/11/12     | Screen 1; BR-10/11/14                         | [Rehearsal runbook](SS-1100-RICE-REHEARSAL.md); merged BE PR146/148/149; FE PR86                                                                                                                                            | Native file chooser/private image preview, actual React/API/PostgreSQL, QC 190/10 and physical putaway 190 completed on 27 October. Mailpit received one n8n email without duplicates. PR90 merged; rehearsal Done. External deployment mailbox and live AI are not claimed.                           |
| SS-1321          | P2 verification / NFR                     | Coverage/benchmark and trace acceptance       | [Rules benchmark](SS-1321-RULE-BENCHMARK.md); this index                                                                                                                                                                    | Current complete run: rules 200 unit + 17 integration, 77.03% lines; inventory 224 unit + 317 integration, 77.35% lines; five separate rice cases skipped and evidenced separately. Evaluator p95 ≤ 0.329 ms locally. Actual final UAT/defense feedback and baseline-trace acceptance remain unsigned. |

## Design deliverables

The owner explicitly waived Figma and requested editable mockups without it on
26 October. SS-1052/1058/1064/1081 now have 13 SVG screens, an HTML preview and
interaction/state notes in
[FE PR88](https://github.com/SEP490-SmartChain/smartchain_fe/pull/88),
commit `3723bb6`. They are delivered design artifacts, not a statement that Figma
was used. All four subtasks are Done. SS-1063 and SS-1080 were then closed with
their full child sets Done; SS-1088 and full rehearsal remain distinct stories.

## Suggested review/demo sequence

1. **Admin:** open warehouse directory. Show code/region/address, operating hours,
   cutoff, capacity and role-controlled create/status actions. Explain that Admin
   does not perform receiving approval simply by seeing the warehouse.
2. **Owner:** inspect SKU barcode/lot/expiry policy. Create an ASN with one eligible
   receiving warehouse, declared units and cartons. Show advisory distribution,
   explicitly retain the chosen destination/quantity, and submit carton references.
3. **Staff:** select the assigned warehouse and record arrival. Capture evidence,
   count physical units and enter date facts required by the SKU policy. Explain
   that declaration and arrival have not increased sellable stock.
4. **Staff/Manager:** propose QC partition and discrepancy evidence, then switch to
   Manager for review. In the rehearsal200=190accepted+10quarantined. Return/recount
   creates a new round rather than reusing stale approval/evidence.
5. **Staff:** recognize reviewed receiving/quarantine positions. Open the assigned
   putaway task, demonstrate a wrong-bin rejection, then scan matching source,
   destination, SKU/lot and actual quantity. Retry must not duplicate stock.
6. **Owner:** review total200 versus available190 and the quarantined10; show lot,
   bin and expiry details. Do not call all physical stock available or sellable.
7. **Admin/Ops:** show Rules draft/history, reason/version controls and publication.
   Ops simulates allocation; Admin/Ops simulate carrier policy. A synthetic
   projection must display its basis and must not create a reservation or waybill.

## Remaining sign-off checklist

- [x] SS-1304 bin/capacity/QC technical acceptance: 69 complete planning/confirmation
      integration cases and 68 related FE cases passed. The user explicitly selected
      owner-only review (27 October); no independent approval is claimed. Jira Done.
- [x] SS-1305 P2 producer and real P4 consumer accepted: calendar 17 / allocation 48
      integration cases passed, including closed-warehouse fallback and retained
      committed work. [PR153](https://github.com/SEP490-SmartChain/smartchain_be/pull/153)
      merged as `771a8f6` with 7/7 checks. Jira Done for P2. The separate P5 deadline,
      history and alert consumer remains with SS-1266's owner; see the
      [acceptance record](SS-1304-1305-ACCEPTANCE-20261027.md).
- [x] SS-1089/1090 [BE PR151](https://github.com/SEP490-SmartChain/smartchain_be/pull/151)
      and [FE PR89](https://github.com/SEP490-SmartChain/smartchain_fe/pull/89)
      merged. Actual React/API smoke on 27 October verified split 6/4 and COD 80k/40k,
      zero partial BACKORDER, expired-lot rejection, role denial, carrier fallback
      and stale-result invalidation without writes. Jira SS-1088/1089/1090 Done.
- [x] Native browser file selection, private upload/checksum/confirmation and Manager
      image preview demonstrated on the disposable acceptance environment. Screen 1
      completed DN 200 → QC 190/10 → putaway 190 → Seller 200 physical / 190 available.
      FE recovery fix [PR90](https://github.com/SEP490-SmartChain/smartchain_fe/pull/90)
      merged as `ff3e04a`; SS-1098/1100/1101 Done. Synthetic images only.
- [x] WF05 ran through n8n 2.38.7 and the public delivery API to Mailpit: one local
      email, replay without duplicates, no stock side effect. The user selected a
      local mailbox for this demonstration. This is not external mailbox delivery.
- [ ] External notification delivery on the intended deployment remains unverified;
      deployment sign-off must identify its actual environment and recipient.
- [ ] If optional AI is presented, record provider/model, dataset, expected fields,
      human correction and measured accuracy; otherwise mark it optional/pending.
- [ ] Team approves the trace baseline and reconciles RP1/RP3/RP5 IDs without
      renumbering unrelated members' functions or treating method suffixes as features.
- [ ] Final UAT/defense feedback lists actual reviewer, date, findings and smoke
      retest result. Close Critical/Major findings before calling SS-1321 Done.

The table and checklist incorporate the 27 October closure evidence; historical
coverage measurements remain dated in the original Jira notes. The owner-only exception applies to SS-1304/1305, not an invented final UAT
or defense signature. Remaining unchecked rows still need actual acceptance or
external evidence. See [current technical closeout](SS-1321-CURRENT-ACCEPTANCE.md).
