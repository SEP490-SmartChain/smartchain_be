import { S3Client } from '@aws-sdk/client-s3';

import { S3UploadSigner } from './s3-upload-signer';

describe('S3UploadSigner', () => {
  it('creates a path-style SigV4 PUT URL for an S3-compatible endpoint', async () => {
    const client = new S3Client({
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
      },
    });
    const signer = new S3UploadSigner(client, {
      bucket: 'smartchain-uploads',
      expiresInSeconds: 900,
    });

    const result = await signer.signUpload({
      objectKey: 'tenants/tenant-1/users/user-1/avatars/file.webp',
      contentType: 'image/webp',
    });

    const url = new URL(result.uploadUrl);
    expect(`${url.origin}${url.pathname}`).toBe(
      'http://localhost:9000/smartchain-uploads/tenants/tenant-1/users/user-1/avatars/file.webp',
    );
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
  });

  it('creates a path-style SigV4 GET URL for a private object', async () => {
    const client = new S3Client({
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: {
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
      },
    });
    const signer = new S3UploadSigner(client, {
      bucket: 'smartchain-uploads',
      expiresInSeconds: 900,
    });

    const result = await signer.signDownload(
      'tenants/tenant-1/workspace/logo/file.webp',
    );

    const url = new URL(result.downloadUrl);
    expect(`${url.origin}${url.pathname}`).toBe(
      'http://localhost:9000/smartchain-uploads/tenants/tenant-1/workspace/logo/file.webp',
    );
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
  });
});
