import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import type {
  LedgerEntryType,
  PayoutLineStatus,
  PayoutStatementStatus,
} from '@prisma/client';

import { BILLING_TIME_ZONE } from './billing-calendar';
import { commercialError } from './commercial.errors';

interface StatementPdfData {
  readonly id: string;
  readonly tenantId: string;
  readonly sellerName: string;
  readonly revision: number;
  readonly version: number;
  readonly status: PayoutStatementStatus;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly reviewDeadlineAt: Date;
  readonly openingBalanceVnd: string;
  readonly closingBalanceVnd: string;
  readonly eligibleAmountVnd: string;
  readonly approvedAmountVnd: string | null;
}

interface StatementPdfLine {
  readonly id: string;
  readonly ledgerEntryId: string;
  readonly entryType: LedgerEntryType;
  readonly amountVnd: string;
  readonly lineStatus: PayoutLineStatus;
  readonly carryForwardFromLineId: string | null;
}

const FONT_DIRECTORY = join(__dirname, 'assets', 'payout-fonts');
const MAX_BYTES = 4 * 1024 * 1024;
const LEFT = 40;
const WIDTH = 515.28;
const RIGHT = LEFT + WIDTH;
const ROW_START = 344;
const CONTENT_BOTTOM = 748;
const SUMMARY_HEIGHT = 200;
const INK = '#20252A';
const MUTED = '#6B7075';
const PALE = '#FAFAFA';
const BORDER = '#DCE0E3';
const ENTRY_LABELS: Readonly<Record<LedgerEntryType, string>> = {
  FEE: 'Phí dịch vụ',
  COD_CREDIT: 'Thu hộ COD',
  PAYMENT: 'Thanh toán',
  CLAIM_CREDIT: 'Bồi thường',
  ADJUST: 'Điều chỉnh',
  PAYOUT: 'Chi trả',
  DEPOSIT_OFFSET: 'Bù trừ đặt cọc',
  DEPOSIT_REFUND: 'Hoàn đặt cọc',
};
const STATUS_LABELS: Readonly<Record<PayoutStatementStatus, string>> = {
  DRAFT: 'BẢN NHÁP',
  SENT: 'ĐÃ GỬI',
  CONFIRMED: 'ĐÃ XÁC NHẬN',
  AUTO_CONFIRMED: 'TỰ ĐỘNG XÁC NHẬN',
  APPROVED: 'ĐÃ DUYỆT CHI',
  PAID: 'ĐÃ GHI NHẬN CHUYỂN KHOẢN',
  CLOSED: 'ĐÃ ĐÓNG',
};
const LINE_LABELS: Readonly<Record<PayoutLineStatus, string>> = {
  ELIGIBLE: 'Đủ điều kiện',
  DISPUTED: 'Đang khiếu nại',
  CONFIRMED: 'Đã xác nhận',
  PAID: 'Đã chi trả',
  DEFERRED: 'Chuyển kỳ sau',
};

function money(value: string, signed = false): string {
  // Keep all twenty VND digits; grouping must never pass through Number.
  const grouped = value.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return signed && !value.startsWith('-') && value !== '0'
    ? `+${grouped}`
    : grouped;
}

function periodDate(date: Date): string {
  const [year, month, day] = date.toISOString().slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

/** A seller-scoped PDF copy, never bank-payment evidence. */
export async function payoutStatementPdf(
  statement: StatementPdfData,
  lines: readonly StatementPdfLine[],
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    bufferPages: false,
    font: join(FONT_DIRECTORY, 'BeVietnamPro-Regular.ttf'),
    info: { Title: 'ORCA - Sao kê đối soát', Author: 'ORCA' },
  });
  doc.registerFont('Body', join(FONT_DIRECTORY, 'BeVietnamPro-Regular.ttf'));
  doc.registerFont('Strong', join(FONT_DIRECTORY, 'BeVietnamPro-SemiBold.ttf'));
  const chunks: Buffer[] = [];
  let byteLength = 0;
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => {
      byteLength += chunk.length;
      if (byteLength > MAX_BYTES) {
        doc.destroy(
          commercialError(
            'PAYOUT_EXPORT_LIMIT',
            'This statement exceeds the reviewed export size.',
            'BUSINESS_RULE',
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    doc.once('end', () => resolve(Buffer.concat(chunks, byteLength)));
    doc.once('error', reject);
  });
  const text = (
    value: string,
    x: number,
    y: number,
    size = 9,
    options: {
      width?: number;
      strong?: boolean;
      color?: string;
      align?: 'left' | 'right';
    } = {},
  ) => {
    doc
      .font(options.strong ? 'Strong' : 'Body')
      .fontSize(size)
      .fillColor(options.color ?? INK)
      .text(value.normalize('NFC').replace(/[\r\n\t]/g, ' '), x, y, {
        width: options.width ?? RIGHT - x,
        height: size * 1.7,
        lineBreak: false,
        ellipsis: true,
        align: options.align ?? 'left',
      });
  };
  const rule = (y: number) =>
    doc
      .strokeColor(BORDER)
      .lineWidth(0.5)
      .moveTo(LEFT, y)
      .lineTo(RIGHT, y)
      .stroke();
  const deadline = new Intl.DateTimeFormat('en-GB', {
    timeZone: BILLING_TIME_ZONE,
    dateStyle: 'short',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(statement.reviewDeadlineAt);
  let pageNumber = 0;
  const pageHeader = (withTable: boolean) => {
    pageNumber++;
    text('ORCA', LEFT, 27, 20, { strong: true });
    text('SAO KÊ ĐỐI SOÁT', LEFT, 72, 23, { strong: true });
    text('PAYOUT STATEMENT  /  BẢN SAO TÀI CHÍNH', LEFT, 108, 7.5, {
      color: MUTED,
    });
    doc.rect(414, 30, 141, 27).fillAndStroke(PALE, BORDER);
    text(STATUS_LABELS[statement.status], 422, 38, 7.2, {
      width: 125,
      strong: true,
      color: INK,
      align: 'right',
    });
    rule(128);
    text('ĐƠN VỊ NHẬN SAO KÊ', LEFT, 149, 7.5, { strong: true, color: MUTED });
    text(statement.sellerName, LEFT, 166, 13, { width: 302, strong: true });
    text('KỲ ĐỐI SOÁT', 367, 149, 7.5, { strong: true, color: MUTED });
    text(
      `${periodDate(statement.periodStart)} - ${periodDate(statement.periodEnd)}`,
      367,
      168,
      9,
      { width: 188 },
    );
    text(`Seller: ${statement.tenantId}`, LEFT, 194, 7.2, { color: MUTED });
    text(`Mã sao kê: ${statement.id}`, LEFT, 210, 7.2, { color: MUTED });
    text(
      `Revision ${statement.revision}  /  Review ${statement.version}`,
      367,
      194,
      7.5,
      { width: 188, color: MUTED },
    );
    doc.rect(LEFT, 238, WIDTH, 39).strokeColor(BORDER).lineWidth(0.5).stroke();
    text(`Hạn xác nhận / khiếu nại: ${deadline} (UTC+07:00)`, 52, 246, 9, {
      strong: true,
      color: INK,
    });
    text(
      'Vui lòng kiểm tra và phản hồi trên Portal trước thời hạn trên.',
      52,
      261,
      7.3,
      { color: MUTED },
    );
    if (withTable) {
      text('Chi tiết giao dịch', LEFT, 296, 12, { strong: true });
      text(`${lines.length} giao dịch`, 427, 299, 8, {
        width: 128,
        color: MUTED,
        align: 'right',
      });
      doc.rect(LEFT, 319, WIDTH, 25).fill('#F0F1F2');
      text('MÃ GIAO DỊCH / LEDGER', 52, 327, 7, {
        strong: true,
        color: INK,
      });
      text('DIỄN GIẢI', 268, 327, 7, { strong: true });
      text('SỐ TIỀN (VND)', 387, 327, 7, {
        width: 156,
        strong: true,
        color: INK,
        align: 'right',
      });
    }
    rule(782);
    text('ORCA  /  Sao kê tài chính', LEFT, 795, 7.3, { color: MUTED });
    text(`Trang ${pageNumber}`, 470, 795, 7.3, {
      width: 85,
      color: MUTED,
      align: 'right',
    });
    text('Chỉ sử dụng trong phạm vi seller được cấp quyền.', LEFT, 810, 6.5, {
      color: MUTED,
    });
  };
  const summary = (top: number) => {
    text('TỔNG KẾT ĐỐI SOÁT', LEFT, top, 9, { strong: true });
    const values = [
      ['Số dư đầu kỳ', `${money(statement.openingBalanceVnd)} VND`],
      ['Số dư cuối kỳ', `${money(statement.closingBalanceVnd)} VND`],
      [
        'Đủ điều kiện quyết toán (snapshot)',
        `${money(statement.eligibleAmountVnd)} VND`,
      ],
      [
        'Số tiền được duyệt chi',
        statement.approvedAmountVnd === null
          ? 'Chưa duyệt'
          : `${money(statement.approvedAmountVnd)} VND`,
      ],
    ];
    values.forEach(([label = '', value = ''], i) => {
      text(label, LEFT, top + 22 + i * 18, 8.3, { color: MUTED, width: 260 });
      text(value, 306, top + 22 + i * 18, 8.5, {
        width: 249,
        strong: true,
        align: 'right',
      });
    });
    doc.rect(LEFT, top + 102, WIDTH, 60).fillAndStroke('#F3F4F5', BORDER);
    text(
      statement.approvedAmountVnd === null
        ? 'ĐỦ ĐIỀU KIỆN QUYẾT TOÁN / CHỜ DUYỆT'
        : 'SỐ TIỀN ĐÃ DUYỆT CHI',
      54,
      top + 111,
      7.3,
      { strong: true, color: MUTED },
    );
    const amount = money(
      statement.approvedAmountVnd ?? statement.eligibleAmountVnd,
    );
    doc.font('Strong').fontSize(22);
    const amountSize = Math.min(
      22,
      (22 * 422) / Math.max(422, doc.widthOfString(amount)),
    );
    text(amount, 54, top + 128, amountSize, {
      strong: true,
      color: INK,
      width: 422,
    });
    text('VND', 504, top + 138, 9, {
      strong: true,
      color: INK,
      width: 37,
    });
    text(
      'Duyệt chi không phải bằng chứng thanh toán. Tra cứu chuyển khoản trên Portal.',
      LEFT,
      top + 174,
      7,
      { color: MUTED },
    );
    text(
      'Số tiền từng dòng là snapshot; khiếu nại và thao tác review hiện tại xem trên Portal.',
      LEFT,
      top + 187,
      6.7,
      { color: MUTED },
    );
  };
  const render = async () => {
    pageHeader(true);
    let y = ROW_START;
    for (const [i, line] of lines.entries()) {
      const height = line.carryForwardFromLineId ? 60 : 44;
      if (y + height > CONTENT_BOTTOM) {
        doc.addPage();
        // Flush the previous page's compressed chunks instead of retaining page
        // objects or starving the readable stream on long statements.
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (doc.destroyed) return;
        pageHeader(true);
        y = ROW_START;
      }
      if (i % 2 === 0) doc.rect(LEFT, y, WIDTH, height).fill(PALE);
      text(line.ledgerEntryId, 52, y + 10, 7.4, { width: 207 });
      text(ENTRY_LABELS[line.entryType], 268, y + 9, 9, {
        width: 108,
        strong: true,
      });
      const amount = money(line.amountVnd, true);
      doc.font('Strong').fontSize(10);
      const amountSize = Math.min(
        10,
        (10 * 158) / Math.max(158, doc.widthOfString(amount)),
      );
      text(amount, 383, y + 9, amountSize, {
        width: 160,
        strong: true,
        align: 'right',
        color: INK,
      });
      text(`Dòng: ${line.id}`, 52, y + 28, 6.3, { width: 207, color: MUTED });
      text(LINE_LABELS[line.lineStatus], 268, y + 28, 6.8, { color: MUTED });
      if (line.carryForwardFromLineId)
        text(
          `Chuyển từ kỳ trước: ${line.carryForwardFromLineId}`,
          52,
          y + 44,
          6.5,
          { color: MUTED },
        );
      rule(y + height);
      y += height;
    }
    if (lines.length === 0) {
      text('Không có giao dịch trong kỳ.', 52, y + 16, 9, { color: MUTED });
      y += 44;
    }
    let summaryY = y + 18;
    if (summaryY + SUMMARY_HEIGHT > CONTENT_BOTTOM) {
      doc.addPage();
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (doc.destroyed) return;
      pageHeader(false);
      summaryY = 299;
    }
    summary(summaryY);
    doc.end();
  };
  void render().catch((cause: unknown) => {
    doc.destroy(
      cause instanceof Error
        ? cause
        : new Error('PDF rendering failed', { cause }),
    );
  });
  return result;
}
