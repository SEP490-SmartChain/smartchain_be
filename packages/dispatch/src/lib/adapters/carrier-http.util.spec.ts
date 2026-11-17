import axios from 'axios';

import { fetchPdfLabel } from './carrier-http.util';

jest.mock('axios');
const get = jest.mocked(axios.get);

function respond(status: number, body: string): void {
  get.mockResolvedValue({ status, data: Buffer.from(body) });
}
const options = { headers: {}, maxBytes: 1024 };

describe('fetchPdfLabel', () => {
  afterEach(() => jest.resetAllMocks());

  it('returns PDF bytes', async () => {
    respond(200, '%PDF-1.4 label');

    const bytes = await fetchPdfLabel('https://carrier.test/label', options);

    expect(Buffer.from(bytes).toString()).toBe('%PDF-1.4 label');
  });

  it('rejects an HTML page with DISPATCH.LABEL_NOT_PDF unless the carrier opts in', async () => {
    respond(200, '<head><meta charset="UTF-8" /></head>');

    await expect(
      fetchPdfLabel('https://carrier.test/label', options),
    ).rejects.toMatchObject({ code: 'DISPATCH.LABEL_NOT_PDF' });
  });

  it('accepts a printable HTML page when acceptHtml is set (GHN A5 label)', async () => {
    respond(200, '<!DOCTYPE html><html><body>A5</body></html>');

    const bytes = await fetchPdfLabel('https://carrier.test/label', {
      ...options,
      acceptHtml: true,
    });

    expect(Buffer.from(bytes).toString()).toContain('<html>');
  });

  it.each([
    [404, '%PDF-1.4 label'],
    [200, 'not a label'],
    [200, ''],
  ])(
    'rejects status %s with body %p even when HTML is accepted',
    async (status, body) => {
      respond(status, body);

      await expect(
        fetchPdfLabel('https://carrier.test/label', {
          ...options,
          acceptHtml: true,
        }),
      ).rejects.toMatchObject({ code: 'DISPATCH.LABEL_NOT_PDF' });
    },
  );
});
