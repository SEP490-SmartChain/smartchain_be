import type {
  InvoiceSummaryDto,
  InvoiceLineViewDto,
} from '../dto/invoice-query.dto';

function printable(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/[\\()]/g, '\\$&');
}

// The built-in PDF fonts are ASCII-only, so labels are Vietnamese without diacritics.
const LINE_LABELS: Record<string, string> = {
  PLAN_FEE: 'Phi goi dich vu',
  DEPOSIT: 'Tien dat coc',
  PICK_PACK_ORDER: 'Soan va dong goi don hang',
  INBOUND_CARTON: 'Tiep nhan hang nhap kho',
  STORAGE_M3_DAY: 'Luu kho hang hoa',
  RETURN_HANDLING: 'Xu ly hang hoan',
  PACKING_MATERIAL: 'Vat tu dong goi',
  COMBO: 'Dong goi combo',
  DISPOSAL: 'Tieu huy hang hoa',
  FREIGHT: 'Phi van chuyen',
  CLAIM_CREDIT: 'Boi thuong khieu nai',
};

const UNIT_LABELS: Record<string, string> = {
  MONTH: 'thang',
  DEPOSIT: 'khoan',
  ORDER: 'don',
  CARTON: 'thung',
  M3_DAY: 'm3 x ngay',
  PARCEL: 'kien',
  UNIT: 'cai',
  COMBO: 'combo',
  CLAIM: 'khoan',
  ADJUST: 'khoan',
};

const PAYMENT_LABELS: Record<string, string> = {
  PAID: 'Da thanh toan',
  PARTIAL: 'Thanh toan mot phan',
  UNPAID: 'Chua thanh toan',
  EXPIRED: 'Het han',
  LEDGER: 'Da tru vao so tien',
};

const DESCRIPTION_MAX_CHARS = 58;

/** A seller-readable line name: fee codes become words, freight says its direction. */
function lineLabel(line: InvoiceLineViewDto): string {
  const code = line.feeType ?? line.description;
  if (code === 'FREIGHT')
    return line.refType === 'RETURN_ORDER'
      ? 'Phi van chuyen hoan hang'
      : 'Phi van chuyen don hang';
  if (code.startsWith('ADJUST ')) return 'Dieu chinh so tien';
  return LINE_LABELS[code] ?? line.description;
}

/** Line name with its service date and, for a zero fee covered by the plan, that reason. */
function lineDescription(line: InvoiceLineViewDto): string {
  const date = line.eventAt ? ` - ${dateVi(line.eventAt).slice(0, 5)}` : '';
  const included =
    Number(line.amountVnd) === 0 && line.billableEventId ? ' (trong goi)' : '';
  const text = `${lineLabel(line)}${date}${included}`;
  return text.length > DESCRIPTION_MAX_CHARS
    ? `${text.slice(0, DESCRIPTION_MAX_CHARS - 3)}...`
    : text;
}

function unitLabel(unit: string): string {
  return UNIT_LABELS[unit] ?? unit;
}

/** Decimal quantities are stored with six places; print 1 rather than 1.000000. */
function quantityLabel(quantity: string): string {
  return quantity.includes('.')
    ? quantity.replace(/0+$/, '').replace(/\.$/, '')
    : quantity;
}

function paymentLabel(status: string | undefined): string {
  return PAYMENT_LABELS[status ?? ''] ?? status ?? '';
}

// Helvetica advance widths (1/1000 em) of the characters money amounts use, to right-align them.
const HELVETICA_WIDTHS: Record<string, number> = {
  ',': 278,
  '.': 278,
  ' ': 278,
  '-': 333,
  V: 667,
  N: 722,
  D: 722,
};

function helveticaWidth(text: string, size: number): number {
  let units = 0;
  for (const char of text) units += HELVETICA_WIDTHS[char] ?? 556;
  return (units * size) / 1000;
}

function periodLabel(invoice: InvoiceSummaryDto): string {
  return invoice.documentType === 'ONBOARDING'
    ? 'Phi khoi tao'
    : invoice.periodKey;
}

/** Vietnamese day/month/year in the business time zone; raw ISO timestamps are not shown. */
function dateVi(value: string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

function moneyFormat(value: unknown): string {
  const raw = String(value ?? '').trim();
  const str = raw.replace(/\D/g, '');
  // Claim credits and adjustments are negative lines; keep their sign.
  return `${raw.startsWith('-') ? '-' : ''}${str.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

export interface InvoicePdfBankDetails {
  readonly bankCode?: string;
  readonly accountNumber?: string;
  readonly accountName?: string;
}

/** The seller's money ledger when the copy is rendered; what a ledger-settled invoice leaves to pay. */
export interface InvoicePdfLedgerPosition {
  readonly balanceVnd: string;
  readonly debtVnd: string;
  readonly asOf: string;
}

/**
 * An invoice copy. The frozen lines are deterministic; for a ledger-settled service invoice the
 * optional ledger position adds the amount actually owed, dated as of rendering.
 */
export function invoicePdf(
  invoice: InvoiceSummaryDto,
  lines: readonly InvoiceLineViewDto[],
  bank?: InvoicePdfBankDetails,
  ledger?: InvoicePdfLedgerPosition,
): Buffer {
  const pageWidth = 595;
  const pageHeight = 842;
  const left = 40;
  const right = 555;
  const contentWidth = 515;

  const isBulk = lines.length > 25;
  // Service fees were already debited to the seller ledger when they happened; the invoice
  // documents them and is settled through ledger debt, never by a transfer for this invoice.
  const isLedger = invoice.paymentStatus === 'LEDGER';
  const noAmountDue = Number(invoice.totalVnd) === 0 || isLedger;
  const ledgerDebtPositive = /^[1-9]\d*$/.test(ledger?.debtVnd ?? '');
  const tariffRefs = [
    ...new Set(
      lines.flatMap((line) =>
        line.tariffVersionRef ? [line.tariffVersionRef] : [],
      ),
    ),
  ];
  const rowHeight = isBulk ? 15 : 40;
  const firstPageMax = isBulk ? 32 : 7;
  const otherPageMax = isBulk ? 44 : 14;

  interface PageData {
    readonly lines: readonly InvoiceLineViewDto[];
    readonly isFirst: boolean;
    readonly isLast: boolean;
    readonly pageIndex: number;
  }

  const pages: PageData[] = [];
  let remaining = [...lines];

  if (remaining.length <= firstPageMax) {
    pages.push({ lines: remaining, isFirst: true, isLast: true, pageIndex: 1 });
  } else {
    pages.push({
      lines: remaining.slice(0, firstPageMax),
      isFirst: true,
      isLast: false,
      pageIndex: 1,
    });
    remaining = remaining.slice(firstPageMax);

    while (remaining.length > 0) {
      const pageIndex = pages.length + 1;
      const count = Math.min(remaining.length, otherPageMax);
      const isLast = remaining.length <= count;
      pages.push({
        lines: remaining.slice(0, count),
        isFirst: false,
        isLast,
        pageIndex,
      });
      remaining = remaining.slice(count);
    }
  }

  const totalPages = pages.length;

  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>', // F1
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', // F2
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >>', // F3
  ];

  const pageIds: number[] = [];

  for (const page of pages) {
    const pageId = objects.length + 1;
    const streamId = pageId + 1;
    pageIds.push(pageId);

    const stream: string[] = [];
    let currentY = 800;

    if (page.isFirst) {
      // 1. TOP HEADER BANNER (ORCA Brand Dark Teal #0F766E)
      stream.push(
        `0.059 0.463 0.431 rg ${left} 752 ${contentWidth} 54 re f`,
        `0.063 0.725 0.506 rg ${left} 748 ${contentWidth} 4 re f`,
        `1 1 1 rg BT /F1 18 Tf ${left + 16} 780 Td (ORCA) Tj ET`,
        `0.85 0.95 0.92 rg BT /F2 8 Tf ${left + 16} 767 Td (B2B E-COMMERCE FULFILLMENT & WAREHOUSE PLATFORM) Tj ET`,
        `1 1 1 rg BT /F1 14 Tf 375 782 Td (HOA DON DICH VU) Tj ET`,
        `0.85 0.95 0.92 rg BT /F2 8 Tf 375 769 Td (SERVICE INVOICE / ${printable(invoice.invoiceKind)}) Tj ET`,
      );

      // 2. METADATA CARDS
      const cardTop = 732;
      const cardHeight = 66;
      const cardWidth = 248;

      // Left Card: Invoice Info
      stream.push(
        `0.965 0.975 0.985 rg 0.82 0.86 0.90 RG 0.5 w ${left} ${cardTop - cardHeight} ${cardWidth} ${cardHeight} re B`,
        `0.90 0.93 0.96 rg ${left} ${cardTop - 16} ${cardWidth} 16 re f`,
        `0.15 0.20 0.25 rg BT /F1 7.5 Tf ${left + 8} ${cardTop - 12} Td (THONG TIN HOA DON / INVOICE INFO) Tj ET`,
        `0.45 0.48 0.52 rg BT /F1 7.2 Tf ${left + 8} ${cardTop - 28} Td (Ma hoa don:) Tj ET`,
        `0.10 0.12 0.15 rg BT /F2 7.2 Tf ${left + 62} ${cardTop - 28} Td (${printable(invoice.invoiceNo)}) Tj ET`,
        `0.45 0.48 0.52 rg BT /F1 7.2 Tf ${left + 8} ${cardTop - 42} Td (Ky phi:) Tj ET`,
        `0.10 0.12 0.15 rg BT /F2 7.2 Tf ${left + 62} ${cardTop - 42} Td (${printable(periodLabel(invoice))}) Tj ET`,
      );

      // Right Card: Payment & Dates
      const rightCardX = left + cardWidth + 19;
      stream.push(
        `0.965 0.975 0.985 rg 0.82 0.86 0.90 RG 0.5 w ${rightCardX} ${cardTop - cardHeight} ${cardWidth} ${cardHeight} re B`,
        `0.90 0.93 0.96 rg ${rightCardX} ${cardTop - 16} ${cardWidth} 16 re f`,
        `0.15 0.20 0.25 rg BT /F1 7.5 Tf ${rightCardX + 8} ${cardTop - 12} Td (THOI HAN & THANH TOAN / PAYMENT) Tj ET`,
        `0.45 0.48 0.52 rg BT /F1 7.2 Tf ${rightCardX + 8} ${cardTop - 28} Td (Phat hanh:) Tj ET`,
        `0.10 0.12 0.15 rg BT /F2 7.2 Tf ${rightCardX + 68} ${cardTop - 28} Td (${dateVi(invoice.issuedAt)}) Tj ET`,
        `0.45 0.48 0.52 rg BT /F1 7.2 Tf ${rightCardX + 8} ${cardTop - 42} Td (Han thanh toan:) Tj ET`,
        `${noAmountDue ? '0.45 0.48 0.52' : '0.80 0.15 0.15'} rg BT /F1 7.5 Tf ${rightCardX + 68} ${cardTop - 42} Td (${noAmountDue ? '-' : dateVi(invoice.dueOn)}) Tj ET`,
        `0.45 0.48 0.52 rg BT /F1 7.2 Tf ${rightCardX + 8} ${cardTop - 56} Td (Trang thai:) Tj ET`,
        `0.059 0.463 0.431 rg BT /F1 7.5 Tf ${rightCardX + 68} ${cardTop - 56} Td (${printable(isLedger ? paymentLabel(invoice.paymentStatus) : noAmountDue ? 'Khong co khoan phai tra' : paymentLabel(invoice.paymentStatus))}) Tj ET`,
      );

      currentY = cardTop - cardHeight - 14;
    } else {
      // Subsequent page compact header
      stream.push(
        `0.059 0.463 0.431 rg ${left} 788 ${contentWidth} 20 re f`,
        `1 1 1 rg BT /F1 8 Tf ${left + 10} 794 Td (ORCA - HOA DON DICH VU: ${printable(invoice.invoiceNo)}) Tj ET`,
        `BT /F2 7.5 Tf 480 794 Td (Trang ${page.pageIndex} / ${totalPages}) Tj ET`,
      );
      currentY = 776;
    }

    // 3. TABLE HEADER
    const tableHeaderHeight = 20;
    stream.push(
      `0.15 0.23 0.30 rg ${left} ${currentY - tableHeaderHeight} ${contentWidth} ${tableHeaderHeight} re f`,
      `1 1 1 rg BT /F1 7.5 Tf ${left + 8} ${currentY - 14} Td (STT) Tj 40 0 Td (NOI DUNG DONG PHI & DIEN GIAI / DESCRIPTION) Tj 255 0 Td (SO LUONG) Tj 65 0 Td (DON GIA) Tj 65 0 Td (THANH TIEN) Tj ET`,
    );

    currentY -= tableHeaderHeight;
    const tableStartY = currentY;

    // 4. TABLE ROWS
    for (const [idx, line] of page.lines.entries()) {
      const isEven = idx % 2 === 0;
      const bg = isEven ? '1 1 1' : '0.98 0.985 0.99';

      if (!isBulk) {
        // Spacious rich layout for standard invoices (e.g. Onboarding)
        stream.push(
          `${bg} rg ${left} ${currentY - rowHeight} ${contentWidth} ${rowHeight} re f`,
          `0.88 0.90 0.92 RG 0.5 w ${left} ${currentY - rowHeight} m ${right} ${currentY - rowHeight} l S`,
          `0.25 0.30 0.35 rg BT /F1 8 Tf ${left + 10} ${currentY - 13} Td (${line.lineNo}) Tj ET`,
          `0.10 0.15 0.20 rg BT /F1 8.5 Tf ${left + 48} ${currentY - 13} Td (${printable(lineDescription(line))}) Tj ET`,
          `0.20 0.25 0.30 rg BT /F2 8 Tf ${left + 305} ${currentY - 13} Td (${printable(quantityLabel(line.quantity))} ${printable(unitLabel(line.unit))}) Tj ET`,
          `BT /F2 8 Tf ${left + 370} ${currentY - 13} Td (${moneyFormat(line.unitPriceVnd)} VND) Tj ET`,
          `0.059 0.463 0.431 rg BT /F1 8.5 Tf ${left + 435} ${currentY - 13} Td (${moneyFormat(line.amountVnd)} VND) Tj ET`,
        );
      } else {
        // Compact single-line row for bulk files to stay safely within 4MB; columns follow the header.
        stream.push(
          `${bg} rg ${left} ${currentY - rowHeight} ${contentWidth} ${rowHeight} re f`,
          `0.92 0.93 0.94 RG 0.5 w ${left} ${currentY - rowHeight} m ${right} ${currentY - rowHeight} l S`,
          `0.25 0.30 0.35 rg BT /F2 6.5 Tf ${left + 8} ${currentY - 10} Td (${line.lineNo}) Tj ET`,
          `0.10 0.15 0.20 rg BT /F1 6.5 Tf ${left + 48} ${currentY - 10} Td (${printable(lineDescription(line))}) Tj ET`,
          `0.20 0.25 0.30 rg BT /F2 6.5 Tf ${left + 303} ${currentY - 10} Td (${printable(quantityLabel(line.quantity))} ${printable(unitLabel(line.unit))}) Tj ET`,
          `BT /F2 6.5 Tf ${left + 368} ${currentY - 10} Td (${moneyFormat(line.unitPriceVnd)} d) Tj ET`,
          `0.059 0.463 0.431 rg BT /F1 7 Tf ${left + 433} ${currentY - 10} Td (${moneyFormat(line.amountVnd)} d) Tj ET`,
        );
      }

      currentY -= rowHeight;
    }

    const renderedTableHeight = tableStartY - currentY;
    stream.push(
      `0.80 0.83 0.86 RG 0.5 w ${left} ${currentY} ${contentWidth} ${renderedTableHeight + tableHeaderHeight} re S`,
    );

    // 5. SUMMARY & PAYMENT GUIDE (If last page)
    if (page.isLast) {
      const summaryTop = Math.min(currentY - 15, 230);
      const payWidth = 270;
      const payHeight = 115;
      const accountName =
        bank?.accountName?.trim() || 'CONG TY CO PHAN CONG NGHE ORCA';
      const rawBankCode = bank?.bankCode?.trim().toUpperCase();
      const bankLabel =
        !rawBankCode || rawBankCode === 'MB' || rawBankCode === 'MBBANK'
          ? 'TMCP Quan Doi - MB Bank'
          : rawBankCode;
      const accountNumber = bank?.accountNumber?.trim() || '2580199929999';
      const transferContent = `ORCA${invoice.invoiceNo.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}`;

      if (isLedger)
        stream.push(
          `0.965 0.975 0.975 rg 0.059 0.463 0.431 RG 0.8 w ${left} ${summaryTop - payHeight} ${payWidth} ${payHeight} re B`,
          `0.059 0.463 0.431 rg BT /F1 8 Tf ${left + 10} ${summaryTop - 16} Td (CACH THANH TOAN / HOW TO PAY) Tj ET`,
          `0.30 0.33 0.36 rg BT /F2 7 Tf ${left + 10} ${summaryTop - 32} Td (Cac phi tren da duoc tru vao so tien cua shop ngay) Tj 0 -11 Td (khi phat sinh, ORCA khong thu them tong phi nay.) Tj 0 -11 Td (So can thanh toan la phan so tien dang am, da tinh) Tj 0 -11 Td (ca tien COD, khoan da tra va so du cu.) Tj ET`,
          `0.80 0.15 0.15 rg BT /F1 7 Tf ${left + 10} ${summaryTop - 83} Td (${ledger ? (ledgerDebtPositive ? `Can thanh toan: ${moneyFormat(ledger.debtVnd)} VND \\(tinh den ${dateVi(ledger.asOf)}\\)` : `Khong co cong no \\(tinh den ${dateVi(ledger.asOf)}\\)`) : 'Shop chi tra phan so tien bi am \\(cong no\\), neu co.'}) Tj ET`,
          `0.45 0.48 0.52 rg BT /F3 6.5 Tf ${left + 10} ${summaryTop - 97} Td (* Tra cong no tai Seller Portal: Bang ke & so tien >) Tj 0 -10 Td (  Thanh toan toan bo cong no \\(VietQR\\).) Tj ET`,
        );
      else if (!noAmountDue)
        stream.push(
          `0.965 0.975 0.975 rg 0.059 0.463 0.431 RG 0.8 w ${left} ${summaryTop - payHeight} ${payWidth} ${payHeight} re B`,
          `0.059 0.463 0.431 rg BT /F1 8 Tf ${left + 10} ${summaryTop - 16} Td (HUONG DAN THANH TOAN / BANK TRANSFER) Tj ET`,
          `0.30 0.33 0.36 rg BT /F2 7 Tf ${left + 10} ${summaryTop - 32} Td (Don vi thu huong: ${printable(accountName)}) Tj 0 -12 Td (Ngan hang: ${printable(bankLabel)}) Tj 0 -12 Td (So tai khoan: ${printable(accountNumber)}) Tj ET`,
          `0.80 0.15 0.15 rg BT /F1 7 Tf ${left + 10} ${summaryTop - 70} Td (Cu phap CK: ${printable(transferContent)}) Tj ET`,
          `0.45 0.48 0.52 rg BT /F3 6.5 Tf ${left + 10} ${summaryTop - 85} Td (* He thong tu dong xac nhan gach no trong 1-3 phut qua SePay.) Tj 0 -10 Td (* Hoac su dung nut Thanh toan truc tiep tren Seller Portal.) Tj ET`,
        );

      const totalX = left + payWidth + 15;
      const totalWidth = contentWidth - payWidth - 15;
      const totalHeight = 115;
      const totalText = `${moneyFormat(invoice.totalVnd)} VND`;
      const amountRight = right - 12;
      const rightText = (text: string, y: number) =>
        `${amountRight - helveticaWidth(text, 7.5)} ${y} Td (${text}) Tj ET`;
      if (isLedger && ledger) {
        // The fee total was already deducted; the headline is what the seller still owes.
        const balanceText = `${moneyFormat(ledger.balanceVnd)} VND`;
        const debtText = `${moneyFormat(ledger.debtVnd)} VND`;
        stream.push(
          `0.965 0.975 0.985 rg 0.82 0.86 0.90 RG 0.8 w ${totalX} ${summaryTop - totalHeight} ${totalWidth} ${totalHeight} re B`,
          `0.45 0.48 0.52 rg BT /F2 7.5 Tf ${totalX + 10} ${summaryTop - 20} Td (Tong phi trong ky \\(da tru\\):) Tj ET 0.15 0.20 0.25 rg BT /F2 7.5 Tf ${rightText(totalText, summaryTop - 20)}`,
          `0.45 0.48 0.52 rg BT /F2 7.5 Tf ${totalX + 10} ${summaryTop - 34} Td (So du so tien ngay ${dateVi(ledger.asOf)}:) Tj ET 0.15 0.20 0.25 rg BT /F2 7.5 Tf ${rightText(balanceText, summaryTop - 34)}`,
          `0.82 0.86 0.90 RG 0.5 w ${totalX + 8} ${summaryTop - 42} m ${right - 8} ${summaryTop - 42} l S`,
          `0.059 0.463 0.431 rg ${totalX + 6} ${summaryTop - 105} ${totalWidth - 12} 55 re f`,
          `1 1 1 rg BT /F1 8 Tf ${totalX + 12} ${summaryTop - 63} Td (SO TIEN SHOP CAN THANH TOAN:) Tj ET`,
          `BT /F1 14 Tf ${totalX + 12} ${summaryTop - 82} Td (${debtText}) Tj ET`,
          `BT /F3 6.2 Tf ${totalX + 12} ${summaryTop - 98} Td (${ledgerDebtPositive ? `Phan so tien dang am, tinh den ${dateVi(ledger.asOf)}` : 'So tien du, khong can thanh toan'}) Tj ET`,
        );
      } else
        stream.push(
          `0.965 0.975 0.985 rg 0.82 0.86 0.90 RG 0.8 w ${totalX} ${summaryTop - totalHeight} ${totalWidth} ${totalHeight} re B`,
          `0.45 0.48 0.52 rg BT /F2 7.5 Tf ${totalX + 10} ${summaryTop - 20} Td (Tam tinh / Subtotal:) Tj ET 0.15 0.20 0.25 rg BT /F2 7.5 Tf ${rightText(totalText, summaryTop - 20)}`,
          `0.45 0.48 0.52 rg BT /F2 7.5 Tf ${totalX + 10} ${summaryTop - 34} Td (Thue GTGT / VAT \\(0%\\):) Tj ET 0.15 0.20 0.25 rg BT /F2 7.5 Tf ${rightText('0 VND', summaryTop - 34)}`,
          `0.82 0.86 0.90 RG 0.5 w ${totalX + 8} ${summaryTop - 42} m ${right - 8} ${summaryTop - 42} l S`,
          `0.059 0.463 0.431 rg ${totalX + 6} ${summaryTop - 105} ${totalWidth - 12} 55 re f`,
          `1 1 1 rg BT /F1 8 Tf ${totalX + 12} ${summaryTop - 63} Td (${isLedger ? 'TONG PHI TRONG KY:' : noAmountDue ? 'TONG CONG:' : 'TONG CONG CAN THANH TOAN:'}) Tj ET`,
          `BT /F1 14 Tf ${totalX + 12} ${summaryTop - 82} Td (${totalText}) Tj ET`,
          `BT /F3 6.2 Tf ${totalX + 12} ${summaryTop - 98} Td (${isLedger ? 'Da tru vao so tien, khong cong them vao cong no' : 'Da bao gom tat ca cac dong phi va phu phi hop le'}) Tj ET`,
        );
      // Frozen tariff versions stay on the document for audit, once instead of on every line.
      if (tariffRefs.length > 0)
        stream.push(
          `0.45 0.48 0.52 rg BT /F2 6 Tf ${left} ${summaryTop - totalHeight - 12} Td (Ma bang gia ap dung: ${printable(tariffRefs.slice(0, 3).join(', '))}${tariffRefs.length > 3 ? ', ...' : ''}) Tj ET`,
        );
    }

    // 6. FOOTER
    stream.push(
      `0.85 0.88 0.90 RG 0.5 w ${left} 42 m ${right} 42 l S`,
      `0.50 0.54 0.58 rg BT /F2 7 Tf ${left} 30 Td (Chung tu dien tu tao tu dong tu he thong ORCA Platform. Ban sao hoa don hop le.) Tj ET`,
      `BT /F1 7.2 Tf 490 30 Td (Trang ${page.pageIndex} / ${totalPages}) Tj ET`,
      `BT /F3 6.3 Tf ${left} 18 Td (Tra cuu hoa don & thanh toan truc tuyen tai: https://console.orcaaxis.tech/billing | Hotline: 1900-ORCA) Tj ET`,
    );

    const streamText = stream.join('\n');

    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${streamId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(streamText)} >>\nstream\n${streamText}\nendstream`,
    );
  }

  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join(
      '',
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;

  return Buffer.from(pdf);
}

/** Shared finite ASCII renderer for scoped financial document copies (preserved for backwards compatibility). */
export function financialTextPdf(content: readonly string[]): Buffer {
  const wrapped = content.flatMap((text) => text.match(/.{1,94}/gu) ?? ['']);
  const pages: string[][] = [];
  for (let i = 0; i < wrapped.length; i += 48)
    pages.push(wrapped.slice(i, i + 48));
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
  ];
  const pageIds: number[] = [];
  for (const [i, page] of pages.entries()) {
    const pageId = objects.length + 1;
    const streamId = pageId + 1;
    pageIds.push(pageId);
    const stream = `BT /F1 9 Tf 40 800 Td 14 TL\n${[...page, `Page ${i + 1}/${pages.length}`].map((text) => `(${printable(text)}) Tj T*`).join('\n')}\nET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${streamId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join(
      '',
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf);
}
