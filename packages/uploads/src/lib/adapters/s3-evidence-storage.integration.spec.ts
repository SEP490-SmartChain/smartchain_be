import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';

import {
  CreateBucketCommand,
  DeleteObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

import type { EvidenceObject } from '../ports/evidence-storage.port';
import { S3EvidenceStorage } from './s3-evidence-storage';

describe('QC image evidence with disposable MinIO', () => {
  const endpoint = process.env['EVIDENCE_TEST_ENDPOINT'];
  if (
    process.env['ORCA_DISPOSABLE_STORAGE'] !== '1' ||
    !endpoint ||
    !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(endpoint)
  ) {
    throw new Error('Use only a dedicated disposable loopback MinIO fixture.');
  }
  const client = new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: 'synthetic-evidence-test',
      secretAccessKey: 'synthetic-evidence-secret',
    },
  });
  const bucket = 'orca-evidence-test';
  const storage = new S3EvidenceStorage(client, client, {
    bucket,
    expiresInSeconds: 900,
  });
  const keys: string[] = [];
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
    'base64',
  );
  function object(bytes = png): EvidenceObject {
    const objectKey = `receipts/${randomUUID()}/evidence/photo.png`;
    keys.push(objectKey);
    return {
      objectKey,
      contentType: 'image/png',
      fileSizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }
  async function put(
    input: EvidenceObject,
    bytes: Buffer,
    headers?: Record<string, string>,
  ) {
    const signed = await storage.signUpload(input);
    return fetch(signed.uploadUrl, {
      method: signed.method,
      headers: headers ?? signed.headers,
      body: new Uint8Array(bytes),
    });
  }
  beforeAll(async () => {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !['BucketAlreadyOwnedByYou', 'BucketAlreadyExists'].includes(error.name)
      )
        throw error;
    }
  });
  afterAll(async () => {
    for (const Key of keys)
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
    client.destroy();
  });
  it('uploads, verifies and privately downloads the exact image bytes', async () => {
    const input = object();
    expect((await put(input, png)).status).toBe(200);
    await expect(storage.verify(input)).resolves.toBeUndefined();
    const signed = await storage.signDownload(input.objectKey);
    const response = await fetch(signed.downloadUrl);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    expect(
      (await fetch(`${endpoint}/${bucket}/${input.objectKey}`)).status,
    ).toBe(403);
  });
  it('keeps inventory workflow image evidence private and checksum-bound', async () => {
    const input = {
      ...object(),
      objectKey: `inventory-workflows/${randomUUID()}/${randomUUID()}/${randomUUID()}/${createHash('sha256').update(png).digest('hex')}.png`,
    };
    keys.push(input.objectKey);
    expect((await put(input, png)).status).toBe(200);
    await expect(storage.verify(input)).resolves.toBeUndefined();
    expect(
      (await fetch(`${endpoint}/${bucket}/${input.objectKey}`)).status,
    ).toBe(403);
    const signed = await storage.signDownload(input.objectKey);
    expect(
      Buffer.from(await (await fetch(signed.downloadUrl)).arrayBuffer()),
    ).toEqual(png);
  });
  it('reads only checksum-verified private bounded images for AI', async () => {
    const input = object();
    expect((await put(input, png)).status).toBe(200);
    expect(
      Buffer.from(await storage.readVerifiedImage(input, 4 * 1024 * 1024)),
    ).toEqual(png);
    await expect(
      storage.readVerifiedImage(
        { ...input, sha256: '0'.repeat(64) },
        4 * 1024 * 1024,
      ),
    ).rejects.toMatchObject({ code: 'UPLOAD.EVIDENCE_INVALID' });
    await expect(storage.readVerifiedImage(input, 12)).rejects.toMatchObject({
      code: 'UPLOAD.EVIDENCE_INVALID',
    });
  });
  it('stores checksum-bound receipt video above the photo limit and rejects changed bytes', async () => {
    const bytes = Buffer.alloc(6 * 1024 * 1024);
    Buffer.from('000000186674797069736f6d0000020069736f6d6d703432', 'hex').copy(
      bytes,
    );
    const input: EvidenceObject = {
      ...object(bytes),
      contentType: 'video/mp4',
    };
    expect((await put(input, bytes)).status).toBe(200);
    await expect(storage.verify(input)).resolves.toBeUndefined();
    const signed = await storage.signDownload(input.objectKey);
    const result = await fetch(signed.downloadUrl);
    expect(result.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
    const changed = Buffer.from(bytes);
    changed[100] = 1;
    expect((await put(input, changed)).ok).toBe(false);
    await expect(storage.verify(input)).resolves.toBeUndefined();
  });
  it('rejects an upload with a changed body under the original checksum', async () => {
    const input = object();
    const changed = Buffer.from(png);
    changed[20] = changed.readUInt8(20) ^ 1;
    expect((await put(input, changed)).status).toBe(400);
    await expect(storage.verify(input)).rejects.toMatchObject({
      code: 'UPLOAD.EVIDENCE_INVALID',
    });
  });
  it('cannot overwrite confirmed evidence by changing the signed checksum', async () => {
    const input = object();
    expect((await put(input, png)).status).toBe(200);
    const signed = await storage.signUpload(input);
    const changed = Buffer.from(png);
    changed[20] = changed.readUInt8(20) ^ 1;
    const result = await fetch(signed.uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(changed),
      headers: {
        ...signed.headers,
        'x-amz-checksum-sha256': createHash('sha256')
          .update(changed)
          .digest('base64'),
      },
    });
    expect(result.status).toBe(403);
    await expect(storage.verify(input)).resolves.toBeUndefined();
  });
  it('cannot upload with a changed signed content type', async () => {
    const input = object();
    const signed = await storage.signUpload(input);
    const result = await fetch(signed.uploadUrl, {
      method: 'PUT',
      body: new Uint8Array(png),
      headers: { ...signed.headers, 'Content-Type': 'image/jpeg' },
    });
    expect(result.status).toBe(403);
  });
  it('rejects an uploaded text document even with a valid checksum and claimed PNG type', async () => {
    const text = Buffer.from('<svg><script>alert(1)</script></svg>');
    const input = object(text);
    expect((await put(input, text)).status).toBe(200);
    await expect(storage.verify(input)).rejects.toMatchObject({
      code: 'UPLOAD.EVIDENCE_INVALID',
    });
  });
  it('rejects missing objects and mismatched stored size or type', async () => {
    const input = object();
    await expect(storage.verify(input)).rejects.toMatchObject({
      code: 'UPLOAD.EVIDENCE_INVALID',
    });
    expect((await put(input, png)).status).toBe(200);
    await expect(
      storage.verify({ ...input, fileSizeBytes: input.fileSizeBytes + 1 }),
    ).rejects.toMatchObject({ code: 'UPLOAD.EVIDENCE_INVALID' });
    await expect(
      storage.verify({ ...input, contentType: 'image/jpeg' }),
    ).rejects.toMatchObject({ code: 'UPLOAD.EVIDENCE_INVALID' });
  });
});
