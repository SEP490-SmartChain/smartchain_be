import { Inject, Injectable } from '@nestjs/common';
import {
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';

import { ApplicationError, SettlementFileStorage } from '@orca/shared';

import {
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from '../config/s3-upload.config';
import { S3_LABEL_CLIENT } from './s3-shipment-label-storage';

export const MAX_SETTLEMENT_OBJECT_BYTES = 128 * 1024 * 1024;
const MAX_RANGE_BYTES = 8 * 1024 * 1024;

function unavailable(): never {
  throw new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'RECONCILIATION.FILE_STORAGE_UNAVAILABLE',
    message: 'Settlement file storage is unavailable.',
    retryable: true,
  });
}

function validateKey(key: string): void {
  if (!/^reconciliation-settlements\/[0-9a-f-]{36}\.csv$/i.test(key))
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'RECONCILIATION.INVALID_FILE_KEY',
      message: 'Invalid settlement file key.',
    });
}

/** Settlement CSVs are private objects; the worker reads them in bounded byte ranges (NFR-11). */
@Injectable()
export class S3SettlementFileStorage extends SettlementFileStorage {
  constructor(
    @Inject(S3_LABEL_CLIENT) private readonly client: S3Client,
    @Inject(S3_UPLOAD_CONFIG) private readonly config: S3UploadConfig,
  ) {
    super();
  }

  override async put(key: string, csv: Uint8Array): Promise<void> {
    validateKey(key);
    if (csv.byteLength === 0 || csv.byteLength > MAX_SETTLEMENT_OBJECT_BYTES)
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'RECONCILIATION.FILE_SIZE',
        message: 'The settlement file is empty or too large.',
      });
    await this.client
      .send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: csv,
          ContentType: 'text/csv',
        }),
        { abortSignal: AbortSignal.timeout(120000) },
      )
      .catch(unavailable);
  }

  override async getRange(
    key: string,
    startByte: number,
    maxBytes: number,
  ): Promise<Uint8Array> {
    validateKey(key);
    if (
      !Number.isSafeInteger(startByte) ||
      startByte < 0 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > MAX_RANGE_BYTES
    )
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'RECONCILIATION.INVALID_RANGE',
        message: 'Invalid settlement file range.',
      });
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Range: `bytes=${startByte}-${startByte + maxBytes - 1}`,
        }),
        { abortSignal: AbortSignal.timeout(30000) },
      );
      if (!response.Body) return new Uint8Array();
      const bytes = await response.Body.transformToByteArray();
      return bytes.byteLength > maxBytes ? bytes.subarray(0, maxBytes) : bytes;
    } catch (error) {
      // A start offset at or beyond the object size is the normal end of file.
      if (
        error instanceof Error &&
        (error.name === 'InvalidRange' ||
          ('$metadata' in error &&
            (error as { $metadata?: { httpStatusCode?: number } }).$metadata
              ?.httpStatusCode === 416))
      )
        return new Uint8Array();
      return unavailable();
    }
  }
}
