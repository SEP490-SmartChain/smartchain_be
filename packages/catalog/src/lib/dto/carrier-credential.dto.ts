import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import {
  CarrierCredentialAuthType,
  CarrierCredentialStatus,
  DeploymentEnvironment,
} from '@prisma/client';

import { i18nMessage } from '@smartchain/shared';

export class CarrierCredentialsPayloadDto {
  @ApiProperty({
    description: 'Carrier API token or secret key',
    example: '98f3b204-test-token-3f9a',
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(4, 500, { message: i18nMessage('validation.minLength', { min: 4 }) })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  apiToken!: string;

  @ApiPropertyOptional({
    description: 'Shop ID account identifier (mandatory for GHN)',
    example: '12345',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 50, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: i18nMessage('validation.failed'),
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  shopId?: string;

  @ApiPropertyOptional({
    description: 'Username (for BASIC auth)',
    example: 'test_user',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  username?: string;

  @ApiPropertyOptional({
    description: 'Password (for BASIC auth)',
    example: 'secret_pwd',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  password?: string;

  @ApiPropertyOptional({
    description: 'Client secret (for OAUTH2 auth)',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  clientSecret?: string;
}

export class CreateCarrierCredentialDto {
  @ApiProperty({
    description: 'Carrier ID from Carriers table',
    format: 'uuid',
    example: 'b1a2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsUUID('4', { message: i18nMessage('validation.failed') })
  carrierId!: string;

  @ApiProperty({
    description: 'Configuration display name',
    example: 'GHTK Main Warehouse',
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(2, 100, { message: i18nMessage('validation.minLength', { min: 2 }) })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @ApiProperty({
    enum: DeploymentEnvironment,
    example: DeploymentEnvironment.SANDBOX,
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsEnum(DeploymentEnvironment, { message: i18nMessage('validation.failed') })
  environment!: DeploymentEnvironment;

  @ApiProperty({
    enum: CarrierCredentialAuthType,
    example: CarrierCredentialAuthType.API_TOKEN,
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsEnum(CarrierCredentialAuthType, {
    message: i18nMessage('validation.failed'),
  })
  authType!: CarrierCredentialAuthType;

  @ApiProperty({
    description: 'Authentication credentials (AES-256-GCM encrypted at-rest)',
    type: CarrierCredentialsPayloadDto,
  })
  @IsObject({ message: i18nMessage('validation.failed') })
  @ValidateNested()
  @Type(() => CarrierCredentialsPayloadDto)
  credentials!: CarrierCredentialsPayloadDto;
}

export class UpdateCarrierCredentialDto {
  @ApiPropertyOptional({
    description: 'New configuration name',
    example: 'GHTK Main Warehouse - Updated',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(2, 100, { message: i18nMessage('validation.minLength', { min: 2 }) })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name?: string;

  @ApiPropertyOptional({
    enum: DeploymentEnvironment,
    example: DeploymentEnvironment.PRODUCTION,
  })
  @IsOptional()
  @IsEnum(DeploymentEnvironment, { message: i18nMessage('validation.failed') })
  environment?: DeploymentEnvironment;

  @ApiPropertyOptional({
    description: 'New API key (resets status to UNVERIFIED if key changes)',
    type: CarrierCredentialsPayloadDto,
  })
  @IsOptional()
  @IsObject({ message: i18nMessage('validation.failed') })
  @ValidateNested()
  @Type(() => CarrierCredentialsPayloadDto)
  credentials?: CarrierCredentialsPayloadDto;
}

export class ListCarrierCredentialsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.failed') })
  carrierId?: string;

  @ApiPropertyOptional({ enum: DeploymentEnvironment })
  @IsOptional()
  @IsEnum(DeploymentEnvironment, { message: i18nMessage('validation.failed') })
  environment?: DeploymentEnvironment;

  @ApiPropertyOptional({ enum: CarrierCredentialStatus })
  @IsOptional()
  @IsEnum(CarrierCredentialStatus, {
    message: i18nMessage('validation.failed'),
  })
  status?: CarrierCredentialStatus;
}

export class CarrierSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ nullable: true })
  logoUrl!: string | null;
}

export class CarrierCredentialResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  carrierId!: string;

  @ApiProperty({ type: CarrierSummaryDto })
  carrier!: CarrierSummaryDto;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: DeploymentEnvironment })
  environment!: DeploymentEnvironment;

  @ApiProperty({ enum: CarrierCredentialAuthType })
  authType!: CarrierCredentialAuthType;

  @ApiProperty({
    description:
      'Masked key string like ghtk_****3f9a, without plaintext token',
  })
  maskedPreview!: string;

  @ApiProperty({ enum: CarrierCredentialStatus })
  status!: CarrierCredentialStatus;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'date-time' })
  lastPingAt!: Date | null;

  @ApiPropertyOptional({ nullable: true })
  lastPingMessage!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: Date;
}

export class PingTestResultDto {
  @ApiProperty({ format: 'uuid' })
  credentialId!: string;

  @ApiProperty({ enum: CarrierCredentialStatus })
  status!: CarrierCredentialStatus;

  @ApiProperty({ description: 'Response latency in milliseconds' })
  latencyMs!: number;

  @ApiProperty()
  message!: string;

  @ApiProperty({ format: 'date-time' })
  testedAt!: Date;
}

export class DeleteCarrierCredentialResponseDto {
  @ApiProperty({
    example: 'Carrier credential connection removed successfully.',
  })
  message!: string;
}
