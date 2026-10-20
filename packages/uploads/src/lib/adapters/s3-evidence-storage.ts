import { Readable } from 'node:stream';

import { Inject, Injectable } from '@nestjs/common';

import {
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { ApplicationError } from '@orca/shared';

import {
  S3_CLIENT,
  S3_STORAGE_CLIENT,
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from '../config/s3-upload.config';
import {
  invalidEvidence,
  validateEvidenceObject,
  verifyEvidenceBytes,
} from '../domain/evidence-image';
import { uploadStorageUnavailable } from '../domain/upload.errors';
import {
  EvidenceStorage,
  type EvidenceObject,
  type EvidenceUploadUrl,
} from '../ports/evidence-storage.port';

@Injectable()
export class S3EvidenceStorage extends EvidenceStorage {
  constructor(
    @Inject(S3_CLIENT) private readonly signer: S3Client,
    @Inject(S3_STORAGE_CLIENT) private readonly client: S3Client,
    @Inject(S3_UPLOAD_CONFIG) private readonly config: S3UploadConfig,
  ) {
    super();
  }

  override async readVerifiedImage(
    input: EvidenceObject,
    maximumBytes: number,
  ): Promise<Uint8Array> {
    validateEvidenceObject(input);
    if (
      !Number.isSafeInteger(maximumBytes) ||
      maximumBytes < 12 ||
      maximumBytes > 4 * 1024 * 1024 ||
      input.fileSizeBytes > maximumBytes ||
      !['image/png', 'image/jpeg', 'image/webp'].includes(input.contentType)
    )
      throw invalidEvidence();
    const abortSignal = AbortSignal.timeout(10_000);
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: input.objectKey,
        }),
        { abortSignal },
      );
      if (
        !(result.Body instanceof Readable) ||
        result.ContentLength !== input.fileSizeBytes ||
        result.ContentType !== input.contentType
      ) {
        if (result.Body instanceof Readable) result.Body.destroy();
        throw invalidEvidence();
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const value of result.Body) {
        if (!(value instanceof Uint8Array)) throw invalidEvidence();
        size += value.length;
        if (size > maximumBytes || size > input.fileSizeBytes) {
          result.Body.destroy();
          throw invalidEvidence();
        }
        chunks.push(value);
      }
      const bytes = Buffer.concat(chunks);
      verifyEvidenceBytes(input, bytes);
      return bytes;
    } catch (cause) {
      if (cause instanceof ApplicationError) throw cause;
      throw uploadStorageUnavailable(cause);
    }
  }

  override async signUpload(input: EvidenceObject): Promise<EvidenceUploadUrl> {
    validateEvidenceObject(input);
    const expiresInSeconds = Math.min(900, this.config.expiresInSeconds);
    const checksum = Buffer.from(input.sha256, 'hex').toString('base64');
    try {
      const uploadUrl = await getSignedUrl(
        this.signer,
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: input.objectKey,
          ContentType: input.contentType,
          ContentLength: input.fileSizeBytes,
          ChecksumSHA256: checksum,
        }),
        {
          expiresIn: expiresInSeconds,
          unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
          signableHeaders: new Set(['content-type']),
        },
      );
      return {
        method: 'PUT',
        uploadUrl,
        expiresInSeconds,
        headers: {
          'Content-Type': input.contentType,
          'x-amz-checksum-sha256': checksum,
        },
      };
    } catch (cause) {
      throw uploadStorageUnavailable(cause);
    }
  }

  override async verify(input: EvidenceObject): Promise<void> {
    validateEvidenceObject(input);
    const abortSignal = AbortSignal.timeout(60_000);
    try {
      const object = { Bucket: this.config.bucket, Key: input.objectKey };
      const head = await this.client.send(new HeadObjectCommand(object), {
        abortSignal,
      });
      if (
        head.ContentLength !== input.fileSizeBytes ||
        head.ContentType !== input.contentType
      ) {
        throw invalidEvidence();
      }
      const result = await this.client.send(new GetObjectCommand(object), {
        abortSignal,
      });
      if (
        !result.Body ||
        result.ContentLength !== input.fileSizeBytes ||
        result.ContentType !== input.contentType
      ) {
        throw invalidEvidence();
      }
      verifyEvidenceBytes(input, await result.Body.transformToByteArray());
    } catch (cause) {
      if (cause instanceof ApplicationError) throw cause;
      if (
        cause instanceof Error &&
        ['NoSuchKey', 'NotFound'].includes(cause.name)
      ) {
        throw invalidEvidence();
      }
      throw uploadStorageUnavailable(cause);
    }
  }

  override async signDownload(
    objectKey: string,
  ): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    try {
      const downloadUrl = await getSignedUrl(
        this.signer,
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: objectKey,
        }),
        { expiresIn: Math.min(300, this.config.expiresInSeconds) },
      );
      return {
        downloadUrl,
        expiresInSeconds: Math.min(300, this.config.expiresInSeconds),
      };
    } catch (cause) {
      throw uploadStorageUnavailable(cause);
    }
  }

  override async deleteObject(objectKey: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.config.bucket, Key: objectKey }),
        { abortSignal: AbortSignal.timeout(30_000) },
      );
    } catch (cause) {
      throw uploadStorageUnavailable(cause);
    }
  }
}
