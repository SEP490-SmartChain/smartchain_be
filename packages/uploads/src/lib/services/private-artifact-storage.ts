import { createHash } from 'node:crypto';

import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';

import { ApplicationError } from '@smartchain/shared';

import {
  S3_CLIENT,
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from '../config/s3-upload.config';

export const PRIVATE_ARTIFACT_S3 = Symbol('PRIVATE_ARTIFACT_S3');

/** Server-created evidence only. The owning domain must authorize every download by its persisted resource ID. */
@Injectable()
export class PrivateArtifactStorage {
  constructor(
    @Inject(PRIVATE_ARTIFACT_S3) private readonly client: S3Client,
    @Inject(S3_UPLOAD_CONFIG) private readonly config: S3UploadConfig,
    @Inject(S3_CLIENT) private readonly signer: S3Client,
  ) {}

  async putImmutable(
    key: string,
    bytes: Uint8Array,
    contentType: 'application/pdf' | 'application/json',
  ): Promise<string> {
    if (
      !/^(tenants\/[a-f0-9-]{36}\/contracts\/[a-f0-9-]{36}|commercial\/agreements\/[a-f0-9-]{36})\/[a-z0-9-]+\.(pdf|json)$/.test(
        key,
      ) ||
      bytes.length === 0 ||
      bytes.length > 20 * 1024 * 1024
    ) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'UPLOAD.ARTIFACT_INVALID',
        message: 'Invalid private evidence key or size.',
      });
    }
    const hash = createHash('sha256').update(bytes).digest('hex');
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: bytes,
          ContentType: contentType,
          Metadata: { sha256: hash },
          IfNoneMatch: '*',
        }),
      );
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'PreconditionFailed') {
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'UPLOAD.ARTIFACT_STORAGE_UNAVAILABLE',
          message: 'Private evidence could not be stored. Retry verification.',
        });
      }
      const existing = await this.evidenceHash(key);
      if (existing !== hash) {
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'UPLOAD.ARTIFACT_HASH_CONFLICT',
          message: 'Existing evidence differs from this verification result.',
        });
      }
    }
    return hash;
  }

  async download(
    key: string,
  ): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    const expiresInSeconds = Math.min(this.config.expiresInSeconds, 300);
    try {
      return {
        downloadUrl: await getSignedUrl(
          this.signer,
          new GetObjectCommand({
            Bucket: this.config.bucket,
            Key: key,
            ResponseContentDisposition: 'attachment',
          }),
          { expiresIn: expiresInSeconds },
        ),
        expiresInSeconds,
      };
    } catch {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'UPLOAD.ARTIFACT_STORAGE_UNAVAILABLE',
        message: 'Private evidence is unavailable.',
      });
    }
  }

  async evidenceHash(key: string): Promise<string> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      const hash = result.Metadata?.['sha256'];
      if (!hash || !/^[a-f0-9]{64}$/.test(hash))
        throw new Error('Missing evidence hash');
      return hash;
    } catch {
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'UPLOAD.ARTIFACT_STORAGE_UNAVAILABLE',
        message: 'The immutable evidence could not be verified.',
      });
    }
  }
}
