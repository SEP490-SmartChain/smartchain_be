# ORCA workflow competitor research

**Reviewed:** 2026-11-05
**Scope:** High-volume order intake, warehouse picking/packing, exception recovery, and seller-facing progress. This is a review of published product documentation, not a hands-on usability study.

## Findings from primary product documentation

### Shopify: bounded batches and explicit fulfillment steps

Shopify describes batch fulfillment as a sequence of configurable steps, with pick lists, labels/documents, and scan-to-verify actions. A batch can contain up to 250 fulfillments. Operators can be assigned to individual steps, completed orders advance as a group, and an order can be moved back or removed from a batch without changing its fulfillment status. Bulk status actions are separate from batch fulfillment and report progress plus failed-item counts. Holds and third-party fulfillment ownership constrain which bulk actions are allowed.

Sources: [Fulfilling orders in batches](https://help.shopify.com/en/manual/fulfillment/fulfilling-orders/batch-fulfillment), [Fulfilling your own orders in bulk](https://help.shopify.com/en/manual/fulfillment/fulfilling-orders/bulk-fulfillment), [Understanding order statuses](https://help.shopify.com/en/manual/fulfillment/managing-orders/order-status).

### Odoo: batch, wave, and cluster solve different warehouse jobs

Odoo distinguishes a batch (several complete transfers), a wave (selected lines from different transfers, split before grouping), and cluster picking (pick for multiple orders and sort into their destinations). Its wave guidance calls out grouping by product/location; batch guidance describes grouping by carrier or destination and sorting at an output location. Barcode guidance keeps the source transfer visible, supports location/product/package scans, and gives immediate visual and audible error feedback. Dispatch management can add scheduled time, dock, vehicle, and capacity context to a batch.

Sources: [Wave transfers](https://www.odoo.com/documentation/16.0/applications/inventory_and_mrp/inventory/shipping_receiving/picking_methods/wave.html), [Batch picking](https://www.odoo.com/documentation/saas-18.4/applications/inventory_and_mrp/inventory/shipping_receiving/picking_methods/batch.html), [Barcode operations](https://www.odoo.com/documentation/17.0/applications/inventory_and_mrp/barcode/operations/receipts_deliveries.html), [Dispatch management](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/inventory/shipping_receiving/setup_configuration/dispatch.html).

### ShipStation: shipment identity and carrier prerequisites matter for label batching

ShipStation's API separates sales orders from shipments, which supports one shipment/label representing items from multiple sales orders where the carrier permits it. Batch labels are a document/processing optimization; every shipment still needs a carrier and service. Multi-package labels are a carrier-dependent way to represent multiple packages within one shipment. This distinction reinforces that ORCA must not infer parcel/waybill equivalence or retry a confirmed booking by creating another shipment.

Sources: [ShipStation API overview](https://docs.shipstation.com/getting-started), [Batch labels](https://docs.shipstation.com/batch-labels), [Create batch](https://docs.shipstation.com/apis/shipengine/docs/reference/create-batch).

## Application to ORCA

| Observed design pattern                                      | ORCA application                                                                                      | Guardrail / follow-up                                                                                                     |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Paginate a large backlog; batch only selected, eligible work | Keep the 1,000-order backlog as a read-only paged queue; preview and create independent bounded waves | Never make one 1,000-order wave. Current server cap remains 50 parcels and 500 lines; preview is only a planning estimate |
| Separate bulk status actions from physical fulfillment work  | Keep order intake/withdrawal, warehouse pick/pack, and carrier handover as distinct commands          | A bulk UI must not silently bypass holds, stock eligibility, carrier ownership, or state/version checks                   |
| Make stages, owners, progress, and failed rows visible       | Add queue age/WIP/exception counts and refreshable seller order-to-parcel tracking                    | Do not imply carrier acceptance or payment collection from a local status                                                 |
| Group work by physical travel patterns                       | Prefer warehouse-approved wave criteria such as location/product and measured cart capacity           | Keep the current stable eligibility/oldest-first baseline until pilot data justifies another priority policy              |
| Preserve source order identity during multi-order work       | Keep order/parcel identity visible on every pick line and task transition                             | Cluster/tote scanning stays disabled until tote identity, mapping, live claims, and atomic fenced confirmation exist      |
| Retry only the failed stage                                  | Keep confirmed booking label retry separate from waybill creation                                     | Unknown booking must be verified; label failure must never create a second waybill                                        |
| Batch operations have progress and per-item failure feedback | Provide bounded result summaries and actionable exceptions for manager/Ops                            | A batch-level success must not hide individual failed orders or partial completion                                        |

## What we should validate with ORCA users

The public documentation supports the workflow patterns above, but it does not prove ORCA users need the same defaults. Pilot separately with warehouse staff/managers and seller owner/staff. Capture task time, queue age, scans per parcel, correction rate, failed-item recovery, and duplicate effects. Confirm with warehouse staff whether the measured unit is a cart slot, tote, parcel, or another physical container before configuring capacity or enabling cluster work.
