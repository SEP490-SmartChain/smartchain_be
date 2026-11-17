import 'reflect-metadata';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from '@aws-sdk/client-s3';
import { S3ShipmentLabelStorage } from './s3-shipment-label-storage';
const id = '00005000-0000-4000-8000-000000000001',
  key = `shipment-labels/${id}/${id}.pdf`;
function harness() {
  const send = jest.fn().mockResolvedValue({});
  return {
    send,
    storage: new S3ShipmentLabelStorage({ send } as unknown as S3Client, {
      bucket: 'private-test',
      expiresInSeconds: 60,
    }),
  };
}
describe('Private shipment label storage', () => {
  it('uses a private object key and PDF content type', async () => {
    const h = harness();
    await h.storage.put(key, Buffer.from('%PDF-test'));
    const command = h.send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'private-test',
      Key: key,
      ContentType: 'application/pdf',
    });
    expect(command.input.ACL).toBeUndefined();
  });
  it('stores a GHN HTML label under an .html key with an HTML content type', async () => {
    const h = harness();
    const htmlKey = `shipment-labels/${id}/${id}.html`;
    await h.storage.put(htmlKey, Buffer.from('<!DOCTYPE html><html></html>'));
    const command = h.send.mock.calls[0]?.[0];
    expect(command.input).toMatchObject({
      Key: htmlKey,
      ContentType: 'text/html; charset=utf-8',
    });
  });
  it('rejects a label whose bytes do not match the key extension', async () => {
    const h = harness();
    await expect(
      h.storage.put(
        `shipment-labels/${id}/${id}.html`,
        Buffer.from('%PDF-test'),
      ),
    ).rejects.toMatchObject({ code: 'DISPATCH.INVALID_LABEL_PDF' });
    expect(h.send).not.toHaveBeenCalled();
  });
  it('reads only bounded HTML bytes from an .html key', async () => {
    const h = harness();
    const body = '<html><body>label</body></html>';
    h.send.mockResolvedValue({
      ContentLength: body.length,
      Body: { transformToByteArray: async () => Buffer.from(body) },
    });
    expect(
      Buffer.from(
        await h.storage.get(`shipment-labels/${id}/${id}.html`),
      ).toString(),
    ).toBe(body);
  });
  it('rejects external URL, HTML under a PDF key and oversized input before S3', async () => {
    const h = harness();
    await expect(
      h.storage.put('https://test.invalid', Buffer.from('%PDF-test')),
    ).rejects.toMatchObject({ code: 'DISPATCH.INVALID_LABEL_KEY' });
    await expect(
      h.storage.put(key, Buffer.from('<html>')),
    ).rejects.toMatchObject({ code: 'DISPATCH.INVALID_LABEL_PDF' });
    await expect(
      h.storage.put(key, Buffer.alloc(4 * 1024 * 1024 + 1)),
    ).rejects.toMatchObject({ code: 'DISPATCH.INVALID_LABEL_PDF' });
    expect(h.send).not.toHaveBeenCalled();
  });
  it('reads only bounded PDF bytes', async () => {
    const h = harness();
    h.send.mockResolvedValue({
      ContentLength: 9,
      Body: { transformToByteArray: async () => Buffer.from('%PDF-test') },
    });
    expect(Buffer.from(await h.storage.get(key)).toString()).toBe('%PDF-test');
    expect(h.send.mock.calls[0]?.[0]).toBeInstanceOf(GetObjectCommand);
  });
  it('sanitizes SDK errors without leaking credentials or endpoints', async () => {
    const h = harness();
    h.send.mockRejectedValue(new Error('secret-token internal-host'));
    await expect(h.storage.get(key)).rejects.toMatchObject({
      code: 'DISPATCH.LABEL_STORAGE_UNAVAILABLE',
      message: 'Private label storage is unavailable.',
    });
  });
});
