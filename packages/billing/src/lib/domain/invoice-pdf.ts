import type {
  InvoiceSummaryDto,
  InvoiceLineViewDto,
} from '../dto/invoice-query.dto';

/** A deterministic invoice copy. Payment information remains a separate live projection. */
export function invoicePdf(
  invoice: InvoiceSummaryDto,
  lines: readonly InvoiceLineViewDto[],
): Buffer {
  const content = [
    `ORCA / ${invoice.invoiceKind}`,
    `Invoice: ${invoice.invoiceNo}`,
    `Period: ${invoice.periodKey}`,
    `Issued: ${invoice.issuedAt ?? ''}`,
    `Due: ${invoice.dueOn}`,
    `Total: ${invoice.totalVnd} VND`,
    '',
    ...lines.flatMap((line) => [
      `${line.lineNo}. ${line.description}`,
      `Qty ${line.quantity} ${line.unit} x ${line.unitPriceVnd} VND = ${line.amountVnd} VND`,
      `Source: ${line.billableEventId ?? line.ledgerEntryId ?? 'CONTRACT ' + invoice.contractId}`,
      `Reference: ${line.refType ?? ''} ${line.refId ?? ''}`,
      `Tariff: ${line.tariffVersionRef ?? ''}`,
      '',
    ]),
  ];
  return financialTextPdf(content);
}

/** Shared finite ASCII renderer for scoped financial document copies. */
export function financialTextPdf(content: readonly string[]): Buffer {
  const printable = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .replace(/[^\x20-\x7e]/g, '?')
      .replace(/[\\()]/g, '\\$&');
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
    const pageId = objects.length + 1,
      streamId = pageId + 1;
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
