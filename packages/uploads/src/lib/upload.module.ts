import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { S3Client } from '@aws-sdk/client-s3';

import { RedisUploadRateLimiter } from './adapters/redis-upload-rate-limiter';
import { S3UploadSigner } from './adapters/s3-upload-signer';
import {
  S3_CLIENT,
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from './config/s3-upload.config';
import { UploadRateLimiter } from './ports/upload-rate-limiter.port';
import { UploadSigner } from './ports/upload-signer.port';
import { UploadService } from './services/upload.service';

@Module({
  imports: [ConfigModule],
  providers: [
    UploadService,
    {
      provide: S3_UPLOAD_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService): S3UploadConfig => ({
        bucket: config.get<string>('S3_BUCKET') || 'smartchain-uploads',
        expiresInSeconds: Number(
          config.get<number>('S3_PRESIGN_EXPIRES_SECONDS') || 900,
        ),
      }),
    },
    {
      provide: S3_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): S3Client =>
        new S3Client({
          endpoint:
            config.get<string>('S3_PRESIGN_ENDPOINT') ||
            config.get<string>('S3_ENDPOINT') ||
            'http://localhost:9000',
          region: config.get<string>('S3_REGION') || 'us-east-1',
          forcePathStyle:
            String(
              config.get<boolean | string>('S3_FORCE_PATH_STYLE', true),
            ) !== 'false',
          credentials: {
            accessKeyId: config.get<string>('S3_ACCESS_KEY') || 'smartchain',
            secretAccessKey:
              config.get<string>('S3_SECRET_KEY') || 'smartchain123',
          },
        }),
    },
    S3UploadSigner,
    RedisUploadRateLimiter,
    { provide: UploadSigner, useExisting: S3UploadSigner },
    { provide: UploadRateLimiter, useExisting: RedisUploadRateLimiter },
  ],
  exports: [UploadService],
})
export class UploadModule {}
