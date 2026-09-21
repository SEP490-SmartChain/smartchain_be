import { Inject, Injectable } from '@nestjs/common';

import {
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import {
  S3_CLIENT,
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from '../config/s3-upload.config';
import {
  UploadSigner,
  type SignedDownload,
  type SignedUpload,
  type SignUploadInput,
} from '../ports/upload-signer.port';

@Injectable()
export class S3UploadSigner extends UploadSigner {
  constructor(
    @Inject(S3_CLIENT) private readonly client: S3Client,
    @Inject(S3_UPLOAD_CONFIG) private readonly config: S3UploadConfig,
  ) {
    super();
  }

  override async signUpload(input: SignUploadInput): Promise<SignedUpload> {
    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: input.objectKey,
      ContentType: input.contentType,
    });
    const uploadUrl = await getSignedUrl(this.client, command, {
      expiresIn: this.config.expiresInSeconds,
    });

    return { uploadUrl, expiresInSeconds: this.config.expiresInSeconds };
  }

  override async signDownload(objectKey: string): Promise<SignedDownload> {
    const downloadUrl = await getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.config.bucket, Key: objectKey }),
      { expiresIn: this.config.expiresInSeconds },
    );

    return { downloadUrl, expiresInSeconds: this.config.expiresInSeconds };
  }
}
