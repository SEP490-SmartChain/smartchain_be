import { Inject, Injectable } from '@nestjs/common';
import {
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { ApplicationError, ShipmentLabelStorage } from '@smartchain/shared';
import {
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from '../config/s3-upload.config';
export const S3_LABEL_CLIENT = Symbol('S3_LABEL_CLIENT');
function unavailable(): never {
  throw new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'DISPATCH.LABEL_STORAGE_UNAVAILABLE',
    message: 'Private label storage is unavailable.',
    retryable: true,
  });
}
function validateKey(key: string): void {
  if (!/^shipment-labels\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/i.test(key))
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'DISPATCH.INVALID_LABEL_KEY',
      message: 'Invalid shipment label artifact.',
    });
}
@Injectable()
export class S3ShipmentLabelStorage extends ShipmentLabelStorage {
  constructor(
    @Inject(S3_LABEL_CLIENT) private readonly client: S3Client,
    @Inject(S3_UPLOAD_CONFIG) private readonly config: S3UploadConfig,
  ) {
    super();
  }
  override async put(key: string, pdf: Uint8Array): Promise<void> {
    validateKey(key);
    if (
      pdf.byteLength > 4 * 1024 * 1024 ||
      Buffer.from(pdf.subarray(0, 5)).toString() !== '%PDF-'
    )
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'DISPATCH.INVALID_LABEL_PDF',
        message: 'A bounded PDF label is required.',
      });
    await this.client
      .send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: pdf,
          ContentType: 'application/pdf',
        }),
        { abortSignal: AbortSignal.timeout(10000) },
      )
      .catch(unavailable);
  }
  override async get(key: string): Promise<Uint8Array> {
    validateKey(key);
    const response = await this.client
      .send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(10000),
      })
      .catch(unavailable);
    if (
      !response.Body ||
      !response.ContentLength ||
      response.ContentLength > 4 * 1024 * 1024
    )
      throw new ApplicationError({
        category: 'DEPENDENCY_RESPONSE',
        code: 'DISPATCH.INVALID_LABEL_PDF',
        message: 'The label artifact is unavailable.',
      });
    const bytes = await response.Body.transformToByteArray().catch(unavailable);
    if (
      bytes.byteLength > 4 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 5)).toString() !== '%PDF-'
    )
      throw new ApplicationError({
        category: 'DEPENDENCY_RESPONSE',
        code: 'DISPATCH.INVALID_LABEL_PDF',
        message: 'The label artifact is unavailable.',
      });
    return bytes;
  }
}
