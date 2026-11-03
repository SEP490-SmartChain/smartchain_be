# Excel order payment totals — 14/10/2026

The seller template adds three green result columns without adding required inputs:

| Column | Meaning                                                                        |
| ------ | ------------------------------------------------------------------------------ |
| R      | Merchandise subtotal minus order discount plus agreed customer shipping charge |
| S      | Merchandise payment/deposit plus shipping payment already received             |
| T      | R minus S: remaining amount to collect on delivery                             |

Only the first row of an order displays its summary. Repeated shop codes group product rows, including noncontiguous rows; blank codes are independent single-product orders. Code and SKU matching is case-sensitive, matching the importer. Noncanonical whitespace in shop codes produces a warning instead of potentially misleading totals.

Explicit line prices take precedence over the editable SKU price sheet. Missing/ambiguous prices, duplicate SKUs, invalid quantities, conflicting order metadata, excessive discounts or payments produce warnings instead of a misleading zero. The existing optional input fields remain collapsed; internal references and formula helpers remain hidden.

The importer ignores all result/helper cells, including edited formulas and cached values. It calculates authoritative amounts from input data. Old 17-column payment templates remain accepted. The spreadsheet is an estimate and does not verify receipt of bank payments.

Verification evidence is stored under `outputs/excel-totals-20261014` in the parent workspace. The native Excel script opens a separate hidden application, recalculates scenarios, restores the sample and saves formula caches. The importer harness validates sample orders and missing inputs without creating orders. This evidence does not represent a live Chrome upload/confirmation test.

Completed: 18 native Excel scenarios; 66 Orders tests including PostgreSQL integration; backend lint/test/build/runtime-check gates across 19 projects; Prettier and diff whitespace checks. The importer harness accepted both sample orders and checked eight missing-input cases. Preview images use native Excel cached results because the separate image renderer does not reproduce Excel's EXACT array calculation; the delivered workbook retains its live formulas.

Illustrative sample: Nguyen Minh Anh has merchandise 307,000 VND, discount 20,000 VND, shipping 30,000 VND and payment received 100,000 VND. Total due is 317,000 VND; remaining collection is 217,000 VND. Contact details and prices in the sample are fictional examples.

## Direct-download compatibility follow-up

Native verification of the raw ExcelJS download exposed a missing `_xlfn.` prefix for `ISFORMULA`. Excel treated the function as unavailable, and the validation fallback incorrectly rejected valid numeric quantities/prices. The previous Artifact Tool export had repaired this prefix, masking the defect in the separately supplied sample. The production generator now writes `_xlfn.ISFORMULA` explicitly, with a regression assertion against the actual exported worksheet XML.

Warnings now distinguish unknown/missing SKU, invalid quantity, unavailable price, duplicate SKU, whitespace in shop codes and overpayments/discounts with the allowed amount. Native Excel verified 19 scenarios on the direct generator output, including the reported name-only product and excessive payment: one 89,000 VND mug minus 20,000 VND discount permits merchandise payment of 69,000 VND, with 30,000 VND shipping still outstanding. Evidence: `outputs/excel-warning-20261014/native-formulas.json` in the parent workspace.
