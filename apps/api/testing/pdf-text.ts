import { inflateSync } from 'node:zlib';

/** Read the text and ToUnicode maps from our PDFKit output without a browser. */
export function payoutPdfText(pdf: Buffer): string[][] {
  const objects = new Map(
    [
      ...pdf.toString('latin1').matchAll(/(\d+) 0 obj\n([\s\S]*?)\nendobj/g),
    ].map((match) => [match[1] ?? '', match[2] ?? '']),
  );
  const stream = (body: string): string => {
    const start = body.indexOf('stream\n') + 7;
    const bytes = Buffer.from(
      body.slice(start, body.lastIndexOf('\nendstream')),
      'latin1',
    );
    return (
      body.includes('/FlateDecode') ? inflateSync(bytes) : bytes
    ).toString();
  };
  const fonts = new Map<string, Map<number, string>>();
  for (const body of objects.values()) {
    for (const [, alias = '', fontId = ''] of body.matchAll(
      /\/(F\d+) (\d+) 0 R/g,
    )) {
      const font = objects.get(fontId) ?? '';
      const unicodeId = /\/ToUnicode (\d+) 0 R/.exec(font)?.[1] ?? '';
      const cmap = stream(objects.get(unicodeId) ?? '');
      const mapping = new Map<number, string>();
      for (const [, start = '', values = ''] of cmap.matchAll(
        /<([0-9a-f]+)> <[0-9a-f]+> \[([^\]]+)\]/gi,
      )) {
        let glyph = parseInt(start, 16);
        for (const [, hex = ''] of values.matchAll(/<([0-9a-f]+)>/gi)) {
          mapping.set(
            glyph++,
            (hex.match(/.{4}/g) ?? [])
              .map((unit) => String.fromCharCode(parseInt(unit, 16)))
              .join(''),
          );
        }
      }
      fonts.set(alias, mapping);
    }
  }
  const pages: string[][] = [];
  for (const body of objects.values()) {
    if (!/\/Type \/Page\s/.test(body)) continue;
    const contentId = /\/Contents (\d+) 0 R/.exec(body)?.[1] ?? '';
    const content = stream(objects.get(contentId) ?? '');
    const text = [...content.matchAll(/BT\n([\s\S]*?)\nET/g)].map(
      ([, block = '']) => {
        const alias = /\/(F\d+) [\d.]+ Tf/.exec(block)?.[1] ?? '';
        return [...block.matchAll(/<([0-9a-f]+)>/gi)]
          .flatMap(([, hex = '']) =>
            (hex.match(/.{4}/g) ?? []).map(
              (unit) => fonts.get(alias)?.get(parseInt(unit, 16)) ?? '\uFFFD',
            ),
          )
          .join('');
      },
    );
    pages.push(text);
  }
  return pages;
}
