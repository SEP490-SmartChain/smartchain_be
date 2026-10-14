/**
 * Minimal single-page PDF for simulator labels. Dispatch stores carrier labels as PDF,
 * so the simulator must serve the same media type as GHN/GHTK. Text is ASCII-only
 * (waybill pattern is validated by the caller), so no font encoding is needed.
 */
export function mockLabelPdf(waybill: string): Buffer {
  const lines = [
    'ORCA TEST LABEL',
    waybill,
    'Simulator - not valid for carrier handover',
  ];
  const text = lines
    .map(
      (line, i) =>
        `BT /F1 ${i === 0 ? 20 : 14} Tf 36 ${200 - i * 40} Td (${line}) Tj ET`,
    )
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 240] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(body));
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
