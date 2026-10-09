# Sprint 4 — P3 inventory

Scope: taitvde180532, SS-1115 (SS-1116–1120), SS-1121 (SS-1122–1125), SS-1306.
Source: Jira read 08/10/2026; current Report3, UC-45–50, BR-05–11/17–19,
NFR-07/08. SRS approval status has not been independently verified.

## SS-1119 public contract

Import `InventoryFacade` from `@smartchain/inventory`; import `InventoryModule` in the
consumer. Commands always carry seller, warehouse and a durable operation key. Context
comes from the authenticated caller, never request body. A stub rejects with
`INVENTORY.NOT_READY` until the implementation branch is included.

`receive` recognizes verified actual receipt in a RECEIVING/QUARANTINE position.
`move` transfers within one warehouse; confirmed putaway is required before SELLABLE.
`adjust` requires approved physical count evidence. `reserveFefo` returns source lot/bin
and reservation references. `consume` requires confirmed picking evidence. `release`
only releases unpicked holds; order cancellation and carrier verification belong to P4.
No mutation endpoint grants sellers free stock writes.

For a multi-line allocation use `facade.transaction(context, tx => ...)` and pass `tx`
to every `reserveFefo` call. A thrown insufficient-stock error must escape that callback
so all previous holds roll back. Context on a supplied transaction must match its owner.

Branches are stacked on the integrated ORCA code, because main still lacks required
schema/auth dependencies. Each task branch records its dependency; do not merge a child
without its parent. Production migrations are outside this local implementation request.
