import type { Workbook } from 'exceljs';

import { EXCEL_SHIP_POLICY_LABELS } from './excel-ship-policy-labels';

/** Presentation only: the importer never trusts these formulas or their cached values. */
export const ORDER_TOTAL_COLUMNS = [
  'Tổng khách phải thanh toán',
  'Khách đã trả',
  'Còn thu khi giao',
  '_orca_unit_price',
  '_orca_line_total',
  '_orca_item_invalid',
] as const;

function integer(ref: string, max: number, min = 0): string {
  const pattern = min === 1 ? `REPT("0",LEN(TRIM(${ref})))` : '"0"';
  // ExcelJS writes formulas verbatim: newer Excel functions need the OOXML prefix.
  return `IFERROR(AND(NOT(_xlfn.ISFORMULA(${ref})),VALUE(${ref})>=${min},VALUE(${ref})<=${max},MOD(VALUE(${ref}),1)=0,OR(ISNUMBER(${ref}),AND(ISTEXT(${ref}),TRIM(${ref})=TEXT(VALUE(${ref}),${pattern})))),FALSE)`;
}

function sku(ref: string): string {
  return `TRIM(LEFT(${ref},FIND(" — ",${ref}&" — ")-1))`;
}

export function writeOrderTotals(book: Workbook, hasShipPolicy = false): void {
  const sheet = book.getWorksheet('Don hang');
  if (!sheet) return;
  book.calcProperties.fullCalcOnLoad = true;
  const max = 999999999999;
  // Include editable price rows up to the same limit enforced by readTemplatePrices.
  const catalogSkus = sku("'San pham'!$A$2:$A$5001");
  const catalogPrices = "'San pham'!$B$2:$B$5001";
  const orderCodes = '$A$2:$A$101';
  const firstResultColumn = hasShipPolicy ? 17 : 18;
  const [
    totalColumn,
    paidColumn,
    codColumn,
    priceColumn,
    lineColumn,
    errorColumn,
  ] = hasShipPolicy
    ? ['Q', 'R', 'S', 'T', 'U', 'V']
    : ['R', 'S', 'T', 'U', 'V', 'W'];
  const lastInputColumn = hasShipPolicy ? 'O' : 'P';
  const lineTotals = `$${lineColumn}$2:$${lineColumn}$101`;
  const itemErrors = `$${errorColumn}$2:$${errorColumn}$101`;

  ORDER_TOTAL_COLUMNS.forEach((header, index) => {
    const col = sheet.getColumn(index + firstResultColumn);
    col.width = index < 3 ? 27 : 20;
    col.hidden = index >= 3;
    col.outlineLevel = 0;
    col.numFmt = '#,##0';
    const cell = sheet.getCell(1, index + firstResultColumn);
    cell.value = header;
    cell.font = {
      name: 'Arial',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF065F46' },
    };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
  });

  for (let row = 2; row <= 101; row++) {
    const code = `A${row}`;
    const product = `G${row}`;
    const price = `I${row}`;
    const qty = `H${row}`;
    const currentSku = sku(product);
    // Arithmetic array masks work in both legacy and dynamic-array Excel.
    // IF returning a range can acquire implicit @ intersections on normal open.
    // Match the importer's case-sensitive codes and SKUs, without wildcard matching.
    const mask = `(--EXACT(TRIM(${orderCodes}&""),TRIM(${code}&""))*--(${code}<>"")+--(ROW(${orderCodes})=ROW())*--(${code}=""))`;
    const lookup = `INDEX(${catalogPrices},MATCH(1,INDEX(--EXACT(${catalogSkus},${currentSku}),0),0))`;
    const available = `SUMPRODUCT(--EXACT(${catalogSkus},${currentSku}))`;
    const effective = `IF(TRIM(${product}&"")="","",IF(${price}<>"",IF(${integer(price, max)},VALUE(${price}),""),IFERROR(IF(AND(${available}=1,NOT(ISBLANK(${lookup})),${integer(lookup, max)}),VALUE(${lookup}),""),"")))`;
    const effectivePrice = `${priceColumn}${row}`;
    sheet.getCell(effectivePrice).value = { formula: effective };

    const duplicates = `SUMPRODUCT(${mask},--EXACT(${sku('$G$2:$G$101')},${currentSku}))`;
    const validItem = `AND(EXACT(${code}&"",TRIM(${code}&"")),TRIM(${product}&"")<>"",${available}>0,${integer(qty, 1000000, 1)},ISNUMBER(${effectivePrice}),${duplicates}=1)`;
    sheet.getCell(`${lineColumn}${row}`).value = {
      formula: `IFERROR(IF(${validItem},VALUE(${qty})*${effectivePrice},0),0)`,
    };
    const emptyRow = `COUNTA(A${row}:${lastInputColumn}${row})=0`;
    sheet.getCell(`${errorColumn}${row}`).value = {
      formula: `IF(${emptyRow},0,IFERROR(IF(NOT(EXACT(${code}&"",TRIM(${code}&""))),5,IF(OR(TRIM(${product}&"")="",${available}=0),1,IF(NOT(${integer(qty, 1000000, 1)}),2,IF(NOT(ISNUMBER(${effectivePrice})),3,IF(${duplicates}<>1,4,0))))),1))`,
    };

    const gross = `SUMPRODUCT(${mask},${lineTotals})`;
    const amount = (column: string) =>
      `IF(TRIM(${column}${row}&"")="",0,VALUE(${column}${row}))`;
    const discount = amount('J');
    const paid = amount('K');
    const shipping = amount('L');
    const shippingPaid = hasShipPolicy ? '0' : amount('M');
    const remaining = `${gross}-${discount}-${paid}+${shipping}-${shippingPaid}`;
    const validMoney = (
      hasShipPolicy ? ['J', 'K', 'L'] : ['J', 'K', 'L', 'M']
    ).map(
      (column) =>
        `AND(NOT(_xlfn.ISFORMULA(${column}${row})),OR(TRIM(${column}${row}&"")="",${integer(`${column}${row}`, max)}))`,
    );
    const conflicts = [
      'B',
      'C',
      'D',
      'E',
      'F',
      'J',
      'K',
      'L',
      'M',
      'N',
      'O',
      ...(hasShipPolicy ? [] : ['P']),
    ].map(
      (column) =>
        `SUMPRODUCT(${mask},--(TRIM($${column}$2:$${column}$101&"")<>""),--NOT(EXACT(TRIM($${column}$2:$${column}$101&""),TRIM(${column}${row}&""))))=0`,
    );
    const policyCell = `TRIM(M${row}&"")`;
    const feeBlank = `TRIM(L${row}&"")=""`;
    const auto = `EXACT(${policyCell},"${EXCEL_SHIP_POLICY_LABELS.CUSTOMER_CARRIER_QUOTE}")`;
    const policy = hasShipPolicy
      ? `AND(NOT(_xlfn.ISFORMULA(M${row})),OR(AND(${feeBlank},OR(${auto},EXACT(${policyCell},"${EXCEL_SHIP_POLICY_LABELS.SHOP_PAYS}"))),AND(NOT(${feeBlank}),EXACT(${policyCell},"${EXCEL_SHIP_POLICY_LABELS.CUSTOMER_FIXED}"))))`
      : `OR(N${row}="",N${row}="Người nhận",N${row}="Khách trả phí giao hàng",AND(OR(N${row}="Người gửi",N${row}="Shop miễn phí giao hàng"),${shipping}=0,${shippingPaid}=0))`;
    const validPayment = `AND(${[...validMoney, ...conflicts, policy, `${discount}<=${gross}`, `${paid}<=${gross}-${discount}`, `${shippingPaid}<=${shipping}`, `${gross}<=${max}`, `${remaining}<=${max}`].join(',')})`;
    const repeated = `AND(${code}<>"",SUMPRODUCT(--EXACT(TRIM($A$2:${code}&""),TRIM(${code}&"")))>1)`;
    const itemMessages = [
      'Chọn sản phẩm từ danh mục hoặc nhập mã SKU',
      'Số lượng phải là số nguyên từ 1 đến 1.000.000',
      'Nhập giá hợp lệ hoặc bổ sung giá trong sheet San pham',
      'SKU bị lặp trong đơn: gộp số lượng vào một dòng',
      'Xóa khoảng trắng thừa trong mã đơn',
    ];
    const itemMessage = itemMessages.reduceRight(
      (next, message, index) =>
        `IF(SUMPRODUCT(${mask},--(${itemErrors}=${index + 1}))>0,"${message}",${next})`,
      '"Kiểm tra sản phẩm/giá/SL"',
    );
    const paymentMessage = `IF(${discount}>${gross},"Giảm giá tối đa "&TEXT(${gross},"#,##0")&" VND",IF(${paid}>${gross}-${discount},"Tiền hàng đã trả tối đa "&TEXT(${gross}-${discount},"#,##0")&" VND",IF(${shippingPaid}>${shipping},"Phí ship đã trả tối đa "&TEXT(${shipping},"#,##0")&" VND","Kiểm tra thông tin/thanh toán")))`;
    const freightPending = '"Phí ship chờ tính"';
    const totalAmount = `${gross}-${discount}+${shipping}`;
    const total = `IF(${emptyRow},"",IF(${repeated},"",IF(SUMPRODUCT(${mask},${itemErrors})>0,${itemMessage},IFERROR(IF(${validPayment},${hasShipPolicy ? `IF(${auto},${freightPending},${totalAmount})` : totalAmount},${paymentMessage}),"Kiểm tra thông tin/thanh toán"))))`;
    const totalCell = `${totalColumn}${row}`;
    const paidCell = `${paidColumn}${row}`;
    const paidVisible = hasShipPolicy
      ? `OR(ISNUMBER(${totalCell}),${totalCell}=${freightPending})`
      : `ISNUMBER(${totalCell})`;
    const pendingCod = hasShipPolicy
      ? `IF(${totalCell}=${freightPending},TEXT(${gross}-${discount}-${paid},"#,##0")&" VND + phí ship chờ tính","")`
      : '""';
    const formulas = [
      total,
      `IF(${paidVisible},${paid}+${shippingPaid},"")`,
      `IF(ISNUMBER(${totalCell}),${totalCell}-${paidCell},${pendingCod})`,
    ];
    formulas.forEach((formula, index) => {
      const cell = sheet.getCell(row, index + firstResultColumn);
      cell.value = { formula };
      cell.font = {
        name: 'Arial',
        size: 11,
        bold: index === 2,
        color: { argb: 'FF065F46' },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFECFDF5' },
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: 'right',
        wrapText: true,
      };
      cell.border = { bottom: { style: 'hair', color: { argb: 'FFD1FAE5' } } };
      cell.dataValidation = {
        type: 'custom',
        formulae: ['FALSE'],
        showErrorMessage: true,
        errorStyle: 'stop',
        errorTitle: 'Ô kết quả tự tính',
        error:
          'Sửa sản phẩm, số lượng, giá hoặc thanh toán ở các cột nhập liệu. Không nhập vào ô kết quả.',
      };
    });
  }
  sheet.addConditionalFormatting({
    ref: `${totalColumn}2:${codColumn}101`,
    rules: [
      {
        type: 'expression',
        priority: 1,
        formulae: [
          `AND($${totalColumn}2<>"",NOT(ISNUMBER($${totalColumn}2))${hasShipPolicy ? `,$${totalColumn}2<>${'"Phí ship chờ tính"'}` : ''})`,
        ],
        style: {
          font: { color: { argb: 'FFB91C1C' } },
          fill: {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFFEF2F2' },
          },
        },
      },
    ],
  });
  sheet.autoFilter = `A1:${codColumn}101`;
  sheet.pageSetup.printArea = `A1:${codColumn}101`;
}
