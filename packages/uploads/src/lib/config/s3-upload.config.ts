export const S3_CLIENT = Symbol('S3_CLIENT');
export const S3_STORAGE_CLIENT = Symbol('S3_STORAGE_CLIENT');
export const S3_UPLOAD_CONFIG = Symbol('S3_UPLOAD_CONFIG');

export interface S3UploadConfig {
  readonly bucket: string;
  readonly expiresInSeconds: number;
}
