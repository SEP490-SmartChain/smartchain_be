import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

export class UpdateCarrierWebhookSettingsDto {
  @ApiProperty({ example: 'https://api.example.com' })
  @IsString()
  @Length(1, 2000)
  publicBaseUrl!: string;

  @ApiProperty()
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(2147483646)
  expectedVersion!: number;

  @ApiPropertyOptional({
    description:
      'New shared secret; omit to keep the current secret. Never returned.',
    minLength: 32,
    maxLength: 128,
  })
  @ValidateIf((_object: unknown, value: unknown) => value !== undefined)
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{32,128}$/)
  token?: string;
}

export class CarrierWebhookSettingsResponseDto {
  @ApiProperty({ enum: ['GHN', 'GHTK', 'VIETTEL_POST'] }) carrierCode!: string;
  @ApiProperty({ enum: ['SANDBOX', 'PRODUCTION'] }) environment!: string;
  @ApiProperty({ nullable: true, type: String }) publicBaseUrl!: string | null;
  @ApiProperty() callbackPath!: string;
  @ApiProperty({ nullable: true, type: String }) callbackUrl!: string | null;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() hasToken!: boolean;
  @ApiProperty({ enum: ['DATABASE', 'ENVIRONMENT', 'NONE'] }) source!: string;
  @ApiProperty() version!: number;
}
