import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { S3Client } from '@aws-sdk/client-s3';

import { S3EvidenceStorage } from './s3-evidence-storage';

describe('S3EvidenceStorage signatures', () => {
  const client = new S3Client({
    endpoint: 'http://localhost:59100',
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: 'synthetic-evidence-test',
      secretAccessKey: 'synthetic-evidence-secret',
    },
  });
  const storage = new S3EvidenceStorage(client, client, {
    bucket: 'orca-evidence-test',
    expiresInSeconds: 900,
  });
  afterAll(() => client.destroy());
  it.each([
    'valid',
    'checksum',
    'size',
    'type',
    'oversize',
    'invalid-body',
  ] as const)(
    'bounds and verifies private AI image bytes: %s',
    async (mode) => {
      const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
      const input = {
        objectKey: 'receipts/synthetic.png',
        contentType: 'image/png' as const,
        fileSizeBytes: png.length,
        sha256: createHash('sha256').update(png).digest('hex'),
      };
      const send = jest.spyOn(client, 'send').mockResolvedValueOnce({
        ContentLength: mode === 'size' ? 13 : png.length,
        ContentType: mode === 'type' ? 'image/jpeg' : 'image/png',
        Body:
          mode === 'invalid-body'
            ? {}
            : Readable.from([
                mode === 'oversize'
                  ? Buffer.alloc(20)
                  : mode === 'checksum'
                    ? Buffer.alloc(12)
                    : png,
              ]),
      } as never);
      try {
        const result = storage.readVerifiedImage(input, 4 * 1024 * 1024);
        if (mode === 'valid') expect(Buffer.from(await result)).toEqual(png);
        else
          await expect(result).rejects.toMatchObject({
            code: 'UPLOAD.EVIDENCE_INVALID',
          });
      } finally {
        send.mockRestore();
      }
    },
  );
  it('binds a SHA-256 checksum and content type in a short-lived upload signature', async () => {
    const sha256 = createHash('sha256').update('synthetic-photo').digest('hex');
    const signed = await storage.signUpload({
      objectKey: 'receipts/test/evidence/test.png',
      contentType: 'image/png' as const,
      fileSizeBytes: 15,
      sha256,
    });
    const url = new URL(signed.uploadUrl);
    const headers = url.searchParams.get('X-Amz-SignedHeaders')?.split(';');
    expect(url.origin).toBe('http://localhost:59100');
    expect(url.pathname).toBe(
      '/orca-evidence-test/receipts/test/evidence/test.png',
    );
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(headers).toEqual(
      expect.arrayContaining(['content-type', 'x-amz-checksum-sha256']),
    );
    expect(url.searchParams.has('x-amz-checksum-sha256')).toBe(false);
    expect(signed.headers['x-amz-checksum-sha256']).toBe(
      Buffer.from(sha256, 'hex').toString('base64'),
    );
  });
  it('limits private reads to five minutes', async () => {
    const signed = await storage.signDownload(
      'receipts/test/evidence/test.png',
    );
    expect(new URL(signed.downloadUrl).searchParams.get('X-Amz-Expires')).toBe(
      '300',
    );
    expect(signed.expiresInSeconds).toBe(300);
  });
  it('rejects malformed upload metadata before storage signing', async () => {
    await expect(
      storage.signUpload({
        objectKey: 'test.png',
        contentType: 'image/png' as const,
        fileSizeBytes: 1,
        sha256: 'bad',
      }),
    ).rejects.toMatchObject({ code: 'UPLOAD.EVIDENCE_INVALID' });
  });
  it('caps photo upload lifetime even if generic upload expiry is longer', async () => {
    const longExpiry = new S3EvidenceStorage(client, client, {
      bucket: 'orca-evidence-test',
      expiresInSeconds: 3600,
    });
    const signed = await longExpiry.signUpload({
      objectKey: 'receipts/test/evidence/test.png',
      contentType: 'image/png' as const,
      fileSizeBytes: 15,
      sha256: createHash('sha256').update('synthetic-photo').digest('hex'),
    });
    expect(signed.expiresInSeconds).toBe(900);
    expect(new URL(signed.uploadUrl).searchParams.get('X-Amz-Expires')).toBe(
      '900',
    );
  });
  it('verifies through the internal storage client, independent of the browser endpoint', async () => {
    const internal = new S3Client({
      endpoint: 'http://minio:9000',
      region: 'us-east-1',
      credentials: {
        accessKeyId: 'synthetic-test',
        secretAccessKey: 'synthetic-secret',
      },
    });
    const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
    const send = jest.spyOn(internal, 'send');
    const signingSend = jest.spyOn(client, 'send');
    send.mockResolvedValueOnce({
      ContentLength: png.length,
      ContentType: 'image/png',
    } as never);
    send.mockResolvedValueOnce({
      ContentLength: png.length,
      ContentType: 'image/png',
      Body: { transformToByteArray: async () => png },
    } as never);
    try {
      const splitEndpoints = new S3EvidenceStorage(client, internal, {
        bucket: 'orca-evidence-test',
        expiresInSeconds: 900,
      });
      await expect(
        splitEndpoints.verify({
          objectKey: 'receipts/test/evidence/test.png',
          contentType: 'image/png' as const,
          fileSizeBytes: png.length,
          sha256: createHash('sha256').update(png).digest('hex'),
        }),
      ).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(2);
      expect(signingSend).not.toHaveBeenCalled();
    } finally {
      send.mockRestore();
      signingSend.mockRestore();
      internal.destroy();
    }
  });
});
