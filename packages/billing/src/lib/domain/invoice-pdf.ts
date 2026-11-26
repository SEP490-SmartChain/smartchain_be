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

const LINE_LABELS: Record<string, string> = {
  PLAN_FEE: 'Phi goi dich vu',
  DEPOSIT: 'Tien dat coc',
};

const UNIT_LABELS: Record<string, string> = {
  MONTH: 'thang',
  DEPOSIT: 'khoan',
};

const PAYMENT_LABELS: Record<string, string> = {
  PAID: 'Da thanh toan',
  PARTIAL: 'Thanh toan mot phan',
  UNPAID: 'Chua thanh toan',
  EXPIRED: 'Het han',
  LEDGER: 'Da ghi so',
};

function lineLabel(description: string): string {
  return LINE_LABELS[description] ?? description;
}

function unitLabel(unit: string): string {
  return UNIT_LABELS[unit] ?? unit;
}

function paymentLabel(status: string | undefined): string {
  return PAYMENT_LABELS[status ?? ''] ?? status ?? '';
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
  const str = String(value ?? '').replace(/\D/g, '');
  return str.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export interface InvoicePdfBankDetails {
  readonly bankCode?: string;
  readonly accountNumber?: string;
  readonly accountName?: string;
}

/** A deterministic invoice copy. Payment information remains a separate live projection. */
export function invoicePdf(
  invoice: InvoiceSummaryDto,
  lines: readonly InvoiceLineViewDto[],
  bank?: InvoicePdfBankDetails,
): Buffer {
  const pageWidth = 595;
  const pageHeight = 842;
  const left = 40;
  const right = 555;
  const contentWidth = 515;

  const isBulk = lines.length > 25;
  const noAmountDue = Number(invoice.totalVnd) === 0;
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
      const cardHeight = 56;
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
        `0.059 0.463 0.431 rg BT /F1 7.5 Tf ${rightCardX + 68} ${cardTop - 56} Td (${printable(noAmountDue ? 'Khong co khoan phai tra' : paymentLabel(invoice.paymentStatus))}) Tj ET`,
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
          `0.10 0.15 0.20 rg BT /F1 8.5 Tf ${left + 48} ${currentY - 13} Td (${printable(lineLabel(line.description))}) Tj ET`,
          `0.20 0.25 0.30 rg BT /F2 8 Tf ${left + 305} ${currentY - 13} Td (${printable(line.quantity)} ${printable(unitLabel(line.unit))}) Tj ET`,
          `BT /F2 8 Tf ${left + 370} ${currentY - 13} Td (${moneyFormat(line.unitPriceVnd)} VND) Tj ET`,
          `0.059 0.463 0.431 rg BT /F1 8.5 Tf ${left + 435} ${currentY - 13} Td (${moneyFormat(line.amountVnd)} VND) Tj ET`,
        );
      } else {
        // Compact single-line row for bulk files to stay safely within 4MB
        stream.push(
          `${bg} rg ${left} ${currentY - rowHeight} ${contentWidth} ${rowHeight} re f`,
          `0.92 0.93 0.94 RG 0.5 w ${left} ${currentY - rowHeight} m ${right} ${currentY - rowHeight} l S`,
          `0.10 0.15 0.20 rg BT /F1 6.5 Tf ${left + 6} ${currentY - 10} Td (${line.lineNo}. ${printable(line.description)}) Tj 70 0 Td (Qty ${printable(line.quantity)} ${printable(line.unit)} x ${printable(line.unitPriceVnd)} VND = ${printable(line.amountVnd)} VND) Tj 170 0 Td (Tariff: ${printable(line.tariffVersionRef ?? '')}) Tj ET`,
          `0.059 0.463 0.431 rg BT /F1 7 Tf ${left + 450} ${currentY - 10} Td (${moneyFormat(line.amountVnd)} d) Tj ET`,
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

      if (!noAmountDue)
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
      stream.push(
        `0.965 0.975 0.985 rg 0.82 0.86 0.90 RG 0.8 w ${totalX} ${summaryTop - totalHeight} ${totalWidth} ${totalHeight} re B`,
        `0.45 0.48 0.52 rg BT /F2 7.5 Tf ${totalX + 10} ${summaryTop - 20} Td (Tam tinh / Subtotal:) Tj ET 0.15 0.20 0.25 rg BT /F2 7.5 Tf ${totalX + 130} ${summaryTop - 20} Td (${moneyFormat(invoice.totalVnd)} VND) Tj ET`,
        `0.45 0.48 0.52 rg BT /F2 7.5 Tf ${totalX + 10} ${summaryTop - 34} Td (Thue GTGT / VAT \\(0%\\):) Tj ET 0.15 0.20 0.25 rg BT /F2 7.5 Tf ${totalX + 175} ${summaryTop - 34} Td (0 VND) Tj ET`,
        `0.82 0.86 0.90 RG 0.5 w ${totalX + 8} ${summaryTop - 42} m ${right - 8} ${summaryTop - 42} l S`,
        `0.059 0.463 0.431 rg ${totalX + 6} ${summaryTop - 105} ${totalWidth - 12} 55 re f`,
        `1 1 1 rg BT /F1 8 Tf ${totalX + 12} ${summaryTop - 56} Td (${noAmountDue ? 'TONG CONG:' : 'TONG CONG CAN THANH TOAN:'}) Tj ET`,
        `BT /F1 14 Tf ${totalX + 12} ${summaryTop - 74} Td (${moneyFormat(invoice.totalVnd)} VND) Tj ET`,
        `BT /F3 6.2 Tf ${totalX + 12} ${summaryTop - 98} Td (Da bao gom tat ca cac dong phi va phu phi hop le) Tj ET`,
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
