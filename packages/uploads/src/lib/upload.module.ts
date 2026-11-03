import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { S3Client } from '@aws-sdk/client-s3';

import { RedisUploadRateLimiter } from './adapters/redis-upload-rate-limiter';
import { S3UploadSigner } from './adapters/s3-upload-signer';
import { S3EvidenceStorage } from './adapters/s3-evidence-storage';
import { EvidenceStorage } from './ports/evidence-storage.port';
import {
  S3_CLIENT,
  S3_STORAGE_CLIENT,
  S3_UPLOAD_CONFIG,
  type S3UploadConfig,
} from './config/s3-upload.config';
import { UploadRateLimiter } from './ports/upload-rate-limiter.port';
import { UploadSigner } from './ports/upload-signer.port';
import { UploadService } from './services/upload.service';
import {
  PRIVATE_ARTIFACT_S3,
  PrivateArtifactStorage,
} from './services/private-artifact-storage';
import { SettlementFileStorage, ShipmentLabelStorage } from '@orca/shared';
import {
  S3_LABEL_CLIENT,
  S3ShipmentLabelStorage,
} from './adapters/s3-shipment-label-storage';
import { S3SettlementFileStorage } from './adapters/s3-settlement-file-storage';

@Module({
  imports: [ConfigModule],
  providers: [
    PrivateArtifactStorage,
    {
      provide: PRIVATE_ARTIFACT_S3,
      inject: [ConfigService],
      useFactory: (config: ConfigService): S3Client =>
        new S3Client({
          endpoint: config.getOrThrow<string>('S3_ENDPOINT'),
          region: config.getOrThrow<string>('S3_REGION'),
          forcePathStyle: config.get<boolean>('S3_FORCE_PATH_STYLE', true),
          credentials: {
            accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY'),
            secretAccessKey: config.getOrThrow<string>('S3_SECRET_KEY'),
          },
        }),
    },
    UploadService,
    {
      provide: S3_LABEL_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new S3Client({
          endpoint: config.getOrThrow<string>('S3_ENDPOINT'),
          region: config.getOrThrow<string>('S3_REGION'),
          forcePathStyle: config.get<boolean>('S3_FORCE_PATH_STYLE', true),
          credentials: {
            accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY'),
            secretAccessKey: config.getOrThrow<string>('S3_SECRET_KEY'),
          },
        }),
    },
    S3ShipmentLabelStorage,
    { provide: ShipmentLabelStorage, useExisting: S3ShipmentLabelStorage },
    S3SettlementFileStorage,
    { provide: SettlementFileStorage, useExisting: S3SettlementFileStorage },
    {
      provide: S3_UPLOAD_CONFIG,
      inject: [ConfigService],
      useFactory: (config: ConfigService): S3UploadConfig => ({
        bucket: config.getOrThrow<string>('S3_BUCKET'),
        expiresInSeconds: config.get<number>('S3_PRESIGN_EXPIRES_SECONDS', 900),
      }),
    },
    {
      provide: S3_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): S3Client =>
        new S3Client({
          endpoint:
            config.get<string>('S3_PRESIGN_ENDPOINT') ||
            config.getOrThrow<string>('S3_ENDPOINT'),
          region: config.getOrThrow<string>('S3_REGION'),
          forcePathStyle: config.get<boolean>('S3_FORCE_PATH_STYLE', true),
          credentials: {
            accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY'),
            secretAccessKey: config.getOrThrow<string>('S3_SECRET_KEY'),
          },
        }),
    },
    {
      provide: S3_STORAGE_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): S3Client =>
        new S3Client({
          endpoint: config.getOrThrow<string>('S3_ENDPOINT'),
          region: config.getOrThrow<string>('S3_REGION'),
          forcePathStyle: config.get<boolean>('S3_FORCE_PATH_STYLE', true),
          credentials: {
            accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY'),
            secretAccessKey: config.getOrThrow<string>('S3_SECRET_KEY'),
          },
        }),
    },
    S3UploadSigner,
    S3EvidenceStorage,
    RedisUploadRateLimiter,
    { provide: UploadSigner, useExisting: S3UploadSigner },
    { provide: EvidenceStorage, useExisting: S3EvidenceStorage },
    { provide: UploadRateLimiter, useExisting: RedisUploadRateLimiter },
  ],
  exports: [
    UploadService,
    PrivateArtifactStorage,
    EvidenceStorage,
    UploadRateLimiter,
    ShipmentLabelStorage,
    SettlementFileStorage,
  ],
})
export class UploadModule {}
