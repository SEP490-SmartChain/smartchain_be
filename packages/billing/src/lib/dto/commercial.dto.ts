import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { PLAN_INCLUDED_SERVICE_OPTIONS } from '../domain/plan-included-services';

export class PlanServiceLabelsDto {
  @ApiProperty() labelVi!: string;
  @ApiProperty() labelEn!: string;
}

export class PlanServiceSelectionDto extends PlanServiceLabelsDto {
  @ApiProperty() code!: string;
}

export class CreatePlanVersionDto {
  @ApiProperty({
    description: 'Latest known version number; zero for a new plan.',
  })
  @IsInt()
  @Min(0)
  expectedVersionNo!: number;
  @ApiProperty({ enum: ['BASIC', 'STANDARD', 'ENTERPRISE'] })
  @IsIn(['BASIC', 'STANDARD', 'ENTERPRISE'])
  code!: 'BASIC' | 'STANDARD' | 'ENTERPRISE';
  @ApiProperty() @IsString() @MaxLength(100) name!: string;
  @ApiProperty({ example: '4000000' })
  @Matches(/^(0|[1-9]\d{0,19})$/)
  monthlyFeeVnd!: string;
  @ApiProperty({ example: 500 })
  @IsInt()
  @Min(0)
  @Max(100000000)
  salesOrderAllowance!: number;
  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  @Max(100000)
  warehouseAllowance!: number;
  @ApiProperty({
    description:
      'Explicit commercial storage allowance in m³; no invented plan default.',
  })
  @Matches(/^(0|[1-9]\d{0,13})(\.\d{1,6})?$/)
  storageAllowanceM3!: string;
  @ApiProperty({
    enum: PLAN_INCLUDED_SERVICE_OPTIONS.map(({ code }) => code),
    isArray: true,
    maxItems: 100,
    description: 'Approved service codes for display. An empty list is valid.',
  })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  includedServices!: string[];
  @ApiProperty() @IsDateString() effectiveFrom!: string;
}

export class PublishAgreementDto {
  @ApiPropertyOptional({
    enum: ['EXISTING_FIELDS', 'ORCA_REFERENCE_16_V1', 'BUSINESS_PROFILE_V1'],
    default: 'EXISTING_FIELDS',
  })
  @IsOptional()
  @IsIn(['EXISTING_FIELDS', 'ORCA_REFERENCE_16_V1', 'BUSINESS_PROFILE_V1'])
  compositionMode?:
    | 'EXISTING_FIELDS'
    | 'ORCA_REFERENCE_16_V1'
    | 'BUSINESS_PROFILE_V1';
  @ApiProperty({
    description:
      'Published BASIC or STANDARD version; ENTERPRISE uses a negotiated custom contract.',
  })
  @IsUUID()
  planVersionId!: string;
  @ApiProperty() @IsUUID() serviceTariffVersionId!: string;
  @ApiPropertyOptional({
    description:
      'Seller freight tariff version; omit to use CARRIER_API (carrier API price per parcel).',
  })
  @IsOptional()
  @IsUUID()
  freightTariffVersionId?: string;
  @ApiProperty() @IsString() @MaxLength(100) versionRef!: string;
  @ApiPropertyOptional({
    description: 'Uses configured SIGNNOW_TEMPLATE_ID when omitted.',
  })
  @IsOptional()
  @Matches(/^[a-f0-9]{40}$/i)
  templateId?: string;
  @ApiProperty() @IsString() @MaxLength(100) signerRole!: string;
  @ApiPropertyOptional({ default: '3000000' })
  @IsOptional()
  @Matches(/^(0|[1-9]\d{0,19})$/)
  depositRequiredVnd?: string;
  @ApiPropertyOptional({ default: '5000000' })
  @IsOptional()
  @Matches(/^(0|[1-9]\d{0,19})$/)
  creditLimitVnd?: string;
  @ApiProperty({
    description: 'Approved claim cap; this task does not specify a default.',
  })
  @Matches(/^(0|[1-9]\d{0,19})$/)
  claimCapVnd!: string;
}

export class ContractBusinessProfileDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(150) legalName!: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(250) address!: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Za-z0-9-]{3,30}$/)
  registrationNumber?: string;
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  representativeName!: string;
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  representativeTitle!: string;
  @ApiProperty()
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  authorityBasis!: string;
  @ApiProperty() @Matches(/^\+?[0-9][0-9 ()-]{6,24}$/) phone!: string;
}

export class SelectedWarehouseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty() isActive!: boolean;
}

export class StartSigningDto {
  @ApiProperty() @IsUUID() agreementId!: string;
  @ApiProperty() @IsString() @MaxLength(100) agreementVersionRef!: string;
  @ApiProperty({ description: 'Stable UUID across retry.' })
  @IsUUID()
  operationKey!: string;
  @ApiPropertyOptional({
    type: ContractBusinessProfileDto,
    description:
      'Required for BUSINESS_PROFILE_V1 agreements. Frozen before signing; not an identity or tenant override.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ContractBusinessProfileDto)
  businessProfile?: ContractBusinessProfileDto;
  @ApiPropertyOptional({
    type: [String],
    description:
      'Active ORCA warehouse UUIDs for ASN intake (Basic: 1; Standard: 1–3).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  warehouseIds?: string[];
}

export class BankReceiptDto {
  @ApiProperty() @IsString() @MaxLength(120) bankReference!: string;
  @ApiProperty() @Matches(/^[1-9]\d{0,19}$/) amountVnd!: string;
  @ApiProperty({
    description:
      'Verified immutable bank evidence reference, scoped to the seller.',
  })
  @IsString()
  @MaxLength(300)
  evidenceKey!: string;
  @ApiProperty() @IsDateString() receivedAt!: string;
  @ApiProperty() @IsUUID() operationKey!: string;
}

export class RequestPlanChangeDto {
  @ApiProperty() @IsUUID() planVersionId!: string;
  @ApiProperty() @IsUUID() operationKey!: string;
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiPropertyOptional({
    type: [String],
    description:
      'Active ORCA warehouse UUIDs for ASN intake on the target plan (Basic: 1; Standard: 1–3).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  warehouseIds?: string[];
}

export class CustomInquiryDto {
  @ApiProperty() @IsString() @MinLength(10) @MaxLength(2000) message!: string;
  @ApiProperty() @IsUUID() operationKey!: string;
}

export class ReconcileSigningDto {
  @ApiProperty({
    description: 'Provider copy belonging to this durable signing reference.',
  })
  @Matches(/^[a-f0-9]{40}$/i)
  documentId!: string;
}

export class CreateCustomContractDto {
  @ApiProperty() @IsUUID() planVersionId!: string;
  @ApiProperty() @IsUUID() serviceTariffVersionId!: string;
  @ApiPropertyOptional({
    description:
      'Seller freight tariff version; omit to use CARRIER_API (carrier API price per parcel).',
  })
  @IsOptional()
  @IsUUID()
  freightTariffVersionId?: string;
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  agreementVersionRef!: string;
  @ApiProperty() @IsDateString() effectiveFrom!: string;
  @ApiPropertyOptional({ default: '3000000' })
  @IsOptional()
  @Matches(/^(0|[1-9]\d{0,19})$/)
  depositRequiredVnd?: string;
  @ApiPropertyOptional({ default: '5000000' })
  @IsOptional()
  @Matches(/^(0|[1-9]\d{0,19})$/)
  creditLimitVnd?: string;
  @ApiProperty() @Matches(/^(0|[1-9]\d{0,19})$/) claimCapVnd!: string;
}

export class CommercialVersionCommandDto {
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class ServiceStatusCommandDto extends CommercialVersionCommandDto {
  @ApiProperty({ enum: ['ACTIVE', 'SUSPENDED'] })
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status!: 'ACTIVE' | 'SUSPENDED';
}

export class RejectPlanChangeDto {
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  @Matches(/\S/)
  reason!: string;
}

export class ContractViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty() contractKind!: string;
  @ApiProperty() status!: string;
  @ApiProperty() agreementVersionRef!: string;
  @ApiProperty() planVersionId!: string;
  @ApiPropertyOptional({ nullable: true }) planName!: string | null;
  @ApiPropertyOptional({ nullable: true }) monthlyFeeVnd!: string | null;
  @ApiPropertyOptional({ type: [PlanServiceLabelsDto] })
  includedServiceLabels?: PlanServiceLabelsDto[];
  @ApiProperty() depositRequiredVnd!: string;
  @ApiProperty() creditLimitVnd!: string;
  @ApiProperty() effectiveFrom!: string;
  @ApiProperty() version!: number;
  @ApiProperty() hasSignedEvidence!: boolean;
  @ApiPropertyOptional({ nullable: true }) acceptedAt!: string | null;
  @ApiPropertyOptional({ nullable: true }) confirmedAt!: string | null;
  @ApiPropertyOptional({
    type: [SelectedWarehouseDto],
    nullable: true,
    description:
      'Selected active ORCA ASN destination warehouses, or null for legacy/Enterprise contracts. Omitted when caller lacks warehouse read scope.',
  })
  selectedWarehouses?: SelectedWarehouseDto[] | null;
}

export class MockOnboardingPaymentDto {
  @ApiProperty({
    description:
      'The signed current contract; amounts are resolved by the server.',
  })
  @IsUUID()
  contractId!: string;
}
