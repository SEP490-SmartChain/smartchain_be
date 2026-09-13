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
    description: 'API Token hoặc Secret Key của hãng',
    example: '98f3b204-test-token-3f9a',
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsString({ message: i18nMessage('validation.string') })
  @Length(4, 512, { message: i18nMessage('validation.minLength', { min: 4 }) })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  apiToken!: string;

  @ApiPropertyOptional({
    description: 'Mã định danh Shop (bắt buộc với GHN)',
    example: '12345',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 64, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  shopId?: string;

  @ApiPropertyOptional({
    description: 'Username (nếu là auth BASIC)',
    example: 'test_user',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  username?: string;

  @ApiPropertyOptional({
    description: 'Password (nếu là auth BASIC)',
    example: 'secret_pwd',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  password?: string;

  @ApiPropertyOptional({
    description: 'Client secret (nếu là auth OAUTH2)',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  clientSecret?: string;
}

export class CreateCarrierCredentialDto {
  @ApiProperty({
    description: 'ID của hãng vận chuyển trong bảng Carrier',
    format: 'uuid',
    example: 'b1a2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d',
  })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @IsUUID('4', { message: i18nMessage('validation.failed') })
  carrierId!: string;

  @ApiProperty({
    description: 'Tên cấu hình phân biệt',
    example: 'GHTK Kho Tổng Hà Nội',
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
    description: 'Thông tin xác thực (được mã hóa AES-256-GCM at-rest)',
    type: CarrierCredentialsPayloadDto,
  })
  @IsObject({ message: i18nMessage('validation.failed') })
  @ValidateNested()
  @Type(() => CarrierCredentialsPayloadDto)
  credentials!: CarrierCredentialsPayloadDto;
}

export class UpdateCarrierCredentialDto {
  @ApiPropertyOptional({
    description: 'Tên cấu hình mới',
    example: 'GHTK Kho Tổng - Đã Cập Nhật',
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
    description:
      'API Key mới (nếu thay đổi key, hệ thống reset status về UNVERIFIED)',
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
    description: 'Chuỗi che dạng ghtk_****3f9a, không chứa plaintext key',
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

  @ApiProperty({ description: 'Độ trễ phản hồi tính bằng mili-giây' })
  latencyMs!: number;

  @ApiProperty()
  message!: string;

  @ApiProperty({ format: 'date-time' })
  testedAt!: Date;
}

export class DeleteCarrierCredentialResponseDto {
  @ApiProperty({ example: 'Gỡ cấu hình kết nối hãng thành công.' })
  message!: string;
}
