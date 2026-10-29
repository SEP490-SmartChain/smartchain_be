import { payoutPdfText } from '../../../testing/pdf-text';
import { payoutStatementPdf } from './payout-statement-pdf';

const id = '10120001-0000-4000-8000-000000000001';
const statement = {
  id,
  tenantId: id,
  sellerName: 'Cửa hàng Đối Soát (Demo)',
  revision: 1,
  version: 2,
  status: 'SENT' as const,
  periodStart: new Date('2026-10-26T00:00:00Z'),
  periodEnd: new Date('2026-11-01T00:00:00Z'),
  reviewDeadlineAt: new Date('2026-11-03T16:59:00Z'),
  openingBalanceVnd: '0',
  closingBalanceVnd: '9775000',
  eligibleAmountVnd: '9775000',
  approvedAmountVnd: null,
};
const line = {
  id,
  ledgerEntryId: id,
  entryType: 'COD_CREDIT' as const,
  amountVnd: '2500000',
  lineStatus: 'ELIGIBLE' as const,
  carryForwardFromLineId: null,
};

describe('payoutStatementPdf', () => {
  it('embeds Vietnamese fonts and preserves signed twenty-digit amounts', async () => {
    const pdf = await payoutStatementPdf(statement, [
      { ...line, amountVnd: '99999999999999999999' },
      { ...line, entryType: 'FEE', amountVnd: '-325000' },
    ]);
    const pages = payoutPdfText(pdf);
    const text = pages.flat();

    expect(pages).toHaveLength(1);
    expect(pdf.toString('latin1')).toContain('/FontFile2');
    expect(text).toContain('Cửa hàng Đối Soát (Demo)');
    expect(text).toContain('SAO KÊ ĐỐI SOÁT');
    expect(text).toContain(
      'Hạn xác nhận / khiếu nại: 03/11/2026, 23:59 (UTC+07:00)',
    );
    expect(text).toContain('26/10/2026 - 01/11/2026');
    expect(text).toContain('+99,999,999,999,999,999,999');
    expect(text).toContain('-325,000');
    expect(text).toContain('9,775,000 VND');
    expect(text.join(' ')).not.toContain('THỰC NHẬN');
    expect(text.join(' ')).not.toContain('\uFFFD');
    expect(pdf.length).toBeLessThan(100_000);
  });

  it('repeats page headers without splitting or dropping ledger and carry references', async () => {
    const lines = Array.from({ length: 37 }, (_, i) => ({
      ...line,
      id: `10120001-0000-4000-8000-${String(i).padStart(12, '0')}`,
      ledgerEntryId: `20120001-0000-4000-8000-${String(i).padStart(12, '0')}`,
      carryForwardFromLineId: i % 2 === 0 ? id : null,
    }));

    const pages = payoutPdfText(await payoutStatementPdf(statement, lines));

    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((page, i) => {
      expect(page).toContain(`Trang ${i + 1}`);
      expect(page).toContain(`Mã sao kê: ${id}`);
      if (page.some((text) => text.startsWith('20120001-')))
        expect(page).toContain('MÃ GIAO DỊCH / LEDGER');
    });
    for (const row of lines) {
      const page = pages.find((body) => body.includes(row.ledgerEntryId));
      expect(page).toContain(`Dòng: ${row.id}`);
      if (row.carryForwardFromLineId)
        expect(page).toContain(`Chuyển từ kỳ trước: ${id}`);
      expect(
        pages.flat().filter((text) => text === row.ledgerEntryId),
      ).toHaveLength(1);
    }
    expect(
      pages.flat().filter((text) => text === 'TỔNG KẾT ĐỐI SOÁT'),
    ).toHaveLength(1);
    expect(pages.at(-1)).toContain('TỔNG KẾT ĐỐI SOÁT');
    expect(pages.at(-1)).toContain('Chưa duyệt');
  });

  it('prints an empty period and zero approval without claiming payment', async () => {
    const pages = payoutPdfText(
      await payoutStatementPdf({ ...statement, approvedAmountVnd: '0' }, []),
    );

    expect(pages).toHaveLength(1);
    expect(pages[0]).toContain('Không có giao dịch trong kỳ.');
    expect(pages[0]).toContain('SỐ TIỀN ĐÃ DUYỆT CHI');
    expect(pages[0]).toContain('0');
    expect(pages[0]).toContain(
      'Duyệt chi không phải bằng chứng thanh toán. Tra cứu chuyển khoản trên Portal.',
    );
  });

  it('fits a long seller name and treats PDF metacharacters as ordinary text', async () => {
    const pages = payoutPdfText(
      await payoutStatementPdf(
        {
          ...statement,
          sellerName: 'Demo \\ (Shop)\n' + 'Đ'.repeat(150),
        },
        [line],
      ),
    );

    expect(pages).toHaveLength(1);
    expect(pages[0]?.join(' ')).toContain('Demo \\ (Shop) Đ');
    expect(pages[0]).toContain(`Seller: ${id}`);
    expect(pages[0]).toContain(`Mã sao kê: ${id}`);
    expect(pages[0]).toContain('Trang 1');
  });
});
