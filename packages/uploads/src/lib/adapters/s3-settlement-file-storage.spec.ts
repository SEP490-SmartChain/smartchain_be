import 'reflect-metadata';

import {
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';

import { S3SettlementFileStorage } from './s3-settlement-file-storage';

const key =
  'reconciliation-settlements/00006000-0000-4000-8000-000000000001.csv';

function harness() {
  const send = jest.fn().mockResolvedValue({});
  return {
    send,
    storage: new S3SettlementFileStorage({ send } as unknown as S3Client, {
      bucket: 'private-test',
      expiresInSeconds: 60,
    }),
  };
}

describe('S3SettlementFileStorage', () => {
  it('stores the CSV as a private text/csv object under the batch key', async () => {
    const h = harness();

    await h.storage.put(key, Buffer.from('header\nrow'));

    const command = h.send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'private-test',
      Key: key,
      ContentType: 'text/csv',
    });
    expect(command.input.ACL).toBeUndefined();
  });

  it('rejects foreign keys and empty files before calling S3', async () => {
    const h = harness();

    await expect(
      h.storage.put('shipment-labels/x.pdf', Buffer.from('x')),
    ).rejects.toMatchObject({ code: 'RECONCILIATION.INVALID_FILE_KEY' });
    await expect(h.storage.put(key, new Uint8Array())).rejects.toMatchObject({
      code: 'RECONCILIATION.FILE_SIZE',
    });

    expect(h.send).not.toHaveBeenCalled();
  });

  it('requests exactly the bounded byte range', async () => {
    const h = harness();
    h.send.mockResolvedValue({
      Body: { transformToByteArray: async () => Buffer.from('abc') },
    });

    await expect(h.storage.getRange(key, 100, 3)).resolves.toEqual(
      Buffer.from('abc'),
    );

    const command = h.send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(GetObjectCommand);
    expect(command.input).toMatchObject({ Key: key, Range: 'bytes=100-102' });
  });

  it('treats a range beyond the end of the object as end of file', async () => {
    const h = harness();
    h.send.mockRejectedValue(
      Object.assign(new Error('range'), { name: 'InvalidRange' }),
    );

    await expect(h.storage.getRange(key, 10, 5)).resolves.toHaveLength(0);
  });

  it('maps other storage failures to a retryable dependency error', async () => {
    const h = harness();
    h.send.mockRejectedValue(new Error('socket hang up'));

    await expect(h.storage.getRange(key, 0, 5)).rejects.toMatchObject({
      code: 'RECONCILIATION.FILE_STORAGE_UNAVAILABLE',
      retryable: true,
    });
  });

  it('rejects an unbounded range before calling S3', async () => {
    const h = harness();

    await expect(
      h.storage.getRange(key, 0, 64 * 1024 * 1024),
    ).rejects.toMatchObject({ code: 'RECONCILIATION.INVALID_RANGE' });

    expect(h.send).not.toHaveBeenCalled();
  });
});
