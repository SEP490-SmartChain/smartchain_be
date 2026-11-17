import { Inject, Injectable } from '@nestjs/common';
import {
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  ApplicationError,
  SHIPMENT_LABEL_MAX_BYTES,
  ShipmentLabelStorage,
  shipmentLabelFormat,
  type ShipmentLabelFormat,
} from '@orca/shared';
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
const CONTENT_TYPES: Readonly<Record<ShipmentLabelFormat, string>> = {
  pdf: 'application/pdf',
  html: 'text/html; charset=utf-8',
};
function validateKey(key: string): ShipmentLabelFormat {
  const match =
    /^shipment-labels\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(pdf|html)$/i.exec(key);
  if (!match)
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'DISPATCH.INVALID_LABEL_KEY',
      message: 'Invalid shipment label artifact.',
    });
  return (match[1] ?? '').toLowerCase() as ShipmentLabelFormat;
}
function invalidLabel(
  message: string,
  category: 'VALIDATION' | 'DEPENDENCY_RESPONSE',
): never {
  throw new ApplicationError({
    category,
    code: 'DISPATCH.INVALID_LABEL_PDF',
    message,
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
  override async put(key: string, label: Uint8Array): Promise<void> {
    const format = validateKey(key);
    if (
      label.byteLength > SHIPMENT_LABEL_MAX_BYTES ||
      shipmentLabelFormat(label) !== format
    )
      invalidLabel(
        'A bounded label matching its format is required.',
        'VALIDATION',
      );
    await this.client
      .send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: label,
          ContentType: CONTENT_TYPES[format],
        }),
        { abortSignal: AbortSignal.timeout(10000) },
      )
      .catch(unavailable);
  }
  override async get(key: string): Promise<Uint8Array> {
    const format = validateKey(key);
    const response = await this.client
      .send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }), {
        abortSignal: AbortSignal.timeout(10000),
      })
      .catch(unavailable);
    if (
      !response.Body ||
      !response.ContentLength ||
      response.ContentLength > SHIPMENT_LABEL_MAX_BYTES
    )
      invalidLabel('The label artifact is unavailable.', 'DEPENDENCY_RESPONSE');
    const bytes = await response.Body.transformToByteArray().catch(unavailable);
    if (
      bytes.byteLength > SHIPMENT_LABEL_MAX_BYTES ||
      shipmentLabelFormat(bytes) !== format
    )
      invalidLabel('The label artifact is unavailable.', 'DEPENDENCY_RESPONSE');
    return bytes;
  }
}
