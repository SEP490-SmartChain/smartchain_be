# SS-1314 Claims baseline

User approved direct Jira/SRS implementation. Execute inline with existing repository conventions; review independently before commit. BE/FE branch `feat/SS-1314-claims-baseline`, based on freshly pulled develop 6b7c433/6106ac8. SS-1221 is committed separately (BE880ae67/FE3633b8a).

Source: Jira SS-1314 and SS-1225, current Drive SRS UC-115/116, BR-48/49/50. Required baseline: Seller Owner evidence, Ops responsibility investigation, Accountant approval/rejection; exact min(declared cost × units, contract cap), one CLAIM_CREDIT through existing LedgerFacade, carrier dispute link without blocking seller credit.

## Decisions

- Reconciliation owns claim workflow; shared storage/ledger ports are bound at application composition. No new package/dependency, no domain import against Nx boundaries.
- Owner creates an item/parcel claim in own seller scope. Live Ops assignment gates investigation; Accountant alone decides. Admin read-only. Staff/Manager/Seller Staff denied.
- Server binds fulfillment item, caps total non-rejected claimed units to parcel quantity under a lock, snapshots the confirmed effective contract cap and existing item declared-cost snapshot where available. A missing historical cost may remain explicitly seller-declared pending human review; never substitute retail price.
- Missing verified photos remains pending; investigation completion/approval requires evidence. Private image upload uses existing EvidenceStorage with before/after I/O authorization. No arbitrary URLs/object keys, raw recipient data or credentials exposed.
- Liability is unknown until Ops records ORCA_WAREHOUSE/CARRIER/SELLER. Seller liability cannot receive compensation. Carrier liability links an actual parcel carrier dispute; recovery does not delay the approved credit.
- Immutable versioned operation journal deduplicates requests and rejects stale changes. Approval and durable credit intent commit atomically. Restricted worker calls LedgerCreditPort/actual LedgerFacade; existing source validation/unique ledger key/claim-credit trigger protects exactly-once posting.
- Zero approved amount has no credit intent and is displayed as no credit due, not a posted payment. Positive credit remains pending until ledger commit; no invented success on worker outage.
- No project/production database or object-store writes. Acceptance uses disposable services and synthetic evidence only.

## Sequence

- [x] Exact-money RED/GREEN and authorization behavior tests.
- [x] Add schema/migration, narrow scope/state/quantity/evidence gateways, workflow service and typed API.
- [x] Add private verified photo operations, storage binding and credit worker using existing LedgerFacade.
- [x] Add Owner/Ops/Accountant UI, central capabilities/route audit, strict schemas/RHF/Zod and vi/en messages.
- [x] Disposable acceptance: cap/liability/reject/duplicate credit/cross-seller/warehouse revocation/quantity races, carrier credit before recovery, photo scope and next-statement visibility.
- [ ] Mandatory gates, independent review, then BE/FE commits before SS-1227.
