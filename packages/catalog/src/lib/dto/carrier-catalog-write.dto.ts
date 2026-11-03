import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TransportMode } from '@prisma/client';
import { i18nMessage } from '@orca/shared';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

const CARRIER_CODE = /^[A-Z0-9][A-Z0-9_-]{0,49}$/;
const SERVICE_CODE = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
const ZONE_CODE = /^[A-Z0-9_-]{1,40}$/;
const PROVINCE_CODE = /^[A-Za-z0-9_-]{1,32}$/;

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const upperTrim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

function all(...decorators: PropertyDecorator[]): PropertyDecorator {
  return (target, key) =>
    decorators.forEach((decorate) => decorate(target, key));
}
const Name = () =>
  all(
    Transform(trim),
    IsString({ message: i18nMessage('validation.string') }),
    MinLength(2, { message: i18nMessage('validation.minLength', { min: 2 }) }),
    MaxLength(100, {
      message: i18nMessage('validation.maxLength', { max: 100 }),
    }),
  );
const ExpectedUpdatedAt = () =>
  all(
    ApiProperty({
      description:
        'updatedAt from the last read; the update fails with 409 when it no longer matches',
      format: 'date-time',
    }),
    IsISO8601({ strict: true }, { message: i18nMessage('validation.isoDate') }),
  );
const ServiceLimit = (max: number, isInteger: boolean) =>
  all(
    ApiPropertyOptional({
      nullable: true,
      minimum: isInteger ? 1 : 0.01,
      maximum: max,
    }),
    IsOptional(),
    ValidateIf((_, value: unknown) => value !== null),
    isInteger
      ? IsInt({ message: i18nMessage('validation.integer') })
      : IsNumber(
          { maxDecimalPlaces: 2 },
          { message: i18nMessage('validation.number') },
        ),
    Min(isInteger ? 1 : 0.01, {
      message: i18nMessage('validation.minimum', {
        min: isInteger ? 1 : 0.01,
      }),
    }),
    Max(max, { message: i18nMessage('validation.maximum', { max }) }),
  );
const Divisor = () =>
  all(
    IsInt({ message: i18nMessage('validation.integer') }),
    Min(1000, { message: i18nMessage('validation.minimum', { min: 1000 }) }),
    Max(20000, { message: i18nMessage('validation.maximum', { max: 20000 }) }),
  );
const EtaDays = () =>
  all(
    ApiProperty({ minimum: 1, maximum: 60 }),
    IsInt({ message: i18nMessage('validation.integer') }),
    Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) }),
    Max(60, { message: i18nMessage('validation.maximum', { max: 60 }) }),
  );

export class CreateCarrierDto {
  @ApiProperty({
    description:
      'Immutable carrier code: uppercase letters, digits, underscore; starts with a letter',
    example: 'VIETTEL_POST',
  })
  @Transform(upperTrim)
  @Matches(CARRIER_CODE, { message: i18nMessage('validation.pattern') })
  code!: string;

  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Name()
  name!: string;

  @ApiPropertyOptional({
    description:
      'ORCA-agreed monthly parcel volume used to select the carrier purchase tariff tier',
    minimum: 0,
    maximum: 2147483647,
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(2147483647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  monthlyPurchaseVolumeCount?: number;

  @ApiPropertyOptional({
    description:
      'Defaults to false: a new carrier has no adapter until an admin enables it',
  })
  @IsOptional()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;
}

export class UpdateCarrierDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 100 })
  @IsOptional()
  @Name()
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;

  @ApiPropertyOptional({
    description:
      'ORCA-agreed monthly parcel volume used to select the carrier purchase tariff tier',
    minimum: 0,
    maximum: 2147483647,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(0, { message: i18nMessage('validation.minimum', { min: 0 }) })
  @Max(2147483647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  monthlyPurchaseVolumeCount?: number;

  @ExpectedUpdatedAt() expectedUpdatedAt!: string;
}

class CarrierServiceLimitsDto {
  @ServiceLimit(2_000_000, true) maxWeightG?: number | null;
  @ServiceLimit(9999.99, false) maxLengthCm?: number | null;
  @ServiceLimit(9999.99, false) maxWidthCm?: number | null;
  @ServiceLimit(9999.99, false) maxHeightCm?: number | null;
  @ServiceLimit(9999.99, false) maxDimensionSumCm?: number | null;
}

export class CreateCarrierServiceDto extends CarrierServiceLimitsDto {
  @ApiProperty({ description: 'Immutable service code', example: 'STANDARD' })
  @Transform(upperTrim)
  @Matches(SERVICE_CODE, { message: i18nMessage('validation.pattern') })
  code!: string;

  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Name()
  name!: string;

  @ApiProperty({ enum: TransportMode })
  @IsEnum(TransportMode, { message: i18nMessage('validation.enum') })
  transportMode!: TransportMode;

  @ApiProperty({ minimum: 1000, maximum: 20000, example: 5000 })
  @Divisor()
  volumetricDivisor!: number;

  @ApiPropertyOptional({ description: 'Defaults to true' })
  @IsOptional()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;
}

export class UpdateCarrierServiceDto extends CarrierServiceLimitsDto {
  @ApiPropertyOptional({ minLength: 2, maxLength: 100 })
  @IsOptional()
  @Name()
  name?: string;

  @ApiPropertyOptional({ enum: TransportMode })
  @IsOptional()
  @IsEnum(TransportMode, { message: i18nMessage('validation.enum') })
  transportMode?: TransportMode;

  @ApiPropertyOptional({
    minimum: 1000,
    maximum: 20000,
    description: 'Rejected with 409 once rate cards reference the service',
  })
  @IsOptional()
  @Divisor()
  volumetricDivisor?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  isActive?: boolean;

  @ExpectedUpdatedAt() expectedUpdatedAt!: string;
}

export class CreateCarrierZoneDto {
  @ApiProperty({ description: 'Origin province code (admin_divisions)' })
  @Matches(PROVINCE_CODE, { message: i18nMessage('validation.pattern') })
  fromProvince!: string;

  @ApiProperty({ description: 'Destination province code (admin_divisions)' })
  @Matches(PROVINCE_CODE, { message: i18nMessage('validation.pattern') })
  toProvince!: string;

  @ApiProperty({
    description: 'Zone code that rate cards select',
    example: 'INTER_REGION',
  })
  @Transform(upperTrim)
  @Matches(ZONE_CODE, { message: i18nMessage('validation.pattern') })
  zone!: string;

  @EtaDays() etaDays!: number;
}

export class UpdateCarrierZoneDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Transform(upperTrim)
  @Matches(ZONE_CODE, { message: i18nMessage('validation.pattern') })
  zone?: string;

  @IsOptional() @EtaDays() etaDays?: number;

  @ExpectedUpdatedAt() expectedUpdatedAt!: string;
}

export class CarrierZoneListQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(100, { message: i18nMessage('validation.maximum', { max: 100 }) })
  limit = 50;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  cursor?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(PROVINCE_CODE, { message: i18nMessage('validation.pattern') })
  fromProvince?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(PROVINCE_CODE, { message: i18nMessage('validation.pattern') })
  toProvince?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(upperTrim)
  @Matches(ZONE_CODE, { message: i18nMessage('validation.pattern') })
  zone?: string;
}

export class CarrierZoneResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() carrierId!: string;
  @ApiProperty() fromProvince!: string;
  @ApiProperty() toProvince!: string;
  @ApiProperty() zone!: string;
  @ApiProperty() etaDays!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class CarrierZoneCodeResponseDto {
  @ApiProperty({ description: 'Selectable zone code for rate cards' })
  zone!: string;
  @ApiProperty({ description: 'Number of province routes using the code' })
  routeCount!: number;
}
