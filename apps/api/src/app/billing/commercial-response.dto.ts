import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  ContractViewDto,
  PlanServiceLabelsDto,
  PlanServiceSelectionDto,
  SelectedWarehouseDto,
} from '@orca/billing';

export class CommercialIdDto {
  @ApiProperty() id!: string;
}
export class CommercialVersionDto {
  @ApiProperty() version!: number;
}
export class ServiceStateDto {
  @ApiProperty() serviceStatus!: string;
  @ApiProperty() serviceVersion!: number;
}
export class MockPaymentResponseDto extends ServiceStateDto {
  @ApiProperty({ format: 'uuid' }) contractId!: string;
}
export class ClosureStateDto {
  @ApiProperty() contractId!: string;
  @ApiProperty() status!: string;
}
export class PlanChangeStateDto extends CommercialIdDto {
  @ApiProperty() status!: string;
  @ApiProperty({ format: 'date' }) effectiveOn!: string;
}
export class InquiryStateDto {
  @ApiProperty() operationKey!: string;
  @ApiProperty({ format: 'date-time' }) submittedAt!: string;
}
export class InquiryViewDto extends InquiryStateDto {
  @ApiProperty() message!: string;
}
export class InquiryListDto {
  @ApiProperty({ type: [InquiryViewDto] }) inquiries!: InquiryViewDto[];
}
export class InquirySellerDto extends CommercialIdDto {
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['REQUESTED', 'DRAFT'] }) stage!: 'REQUESTED' | 'DRAFT';
}
export class InquiryInboxDto {
  @ApiProperty({ type: [InquirySellerDto] }) sellers!: InquirySellerDto[];
  @ApiProperty({ nullable: true, format: 'uuid' }) nextCursor!: string | null;
}
export class ReconciliationQueuedDto {
  @ApiProperty() queued!: boolean;
}
export class BankEvidenceResponseDto {
  @ApiProperty() evidenceKey!: string;
  @ApiProperty() sha256!: string;
}
export class BankReceiptResponseDto {
  @ApiProperty() receiptId!: string;
  @ApiProperty({
    description: 'Exact VND decimal string; never converted to floating point.',
  })
  unallocatedVnd!: string;
  @ApiProperty() serviceActivated!: boolean;
}
export class SellerResourceDto extends CommercialIdDto {
  @ApiProperty() name!: string;
}
export class SellerResourcesDto {
  @ApiProperty({ type: [SellerResourceDto] }) sellers!: SellerResourceDto[];
}
export class EffectivePlanDto extends SellerResourceDto {
  @ApiProperty() code!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty() monthlyFeeVnd!: string;
  @ApiProperty() salesOrderAllowance!: number;
  @ApiProperty() warehouseAllowance!: number;
  @ApiProperty() storageAllowanceM3!: string;
  @ApiProperty({ type: [PlanServiceLabelsDto] })
  includedServiceLabels!: PlanServiceLabelsDto[];
}
export class PlanViewDto extends EffectivePlanDto {
  @ApiProperty() planId!: string;
  @ApiProperty({ nullable: true }) agreementId!: string | null;
  @ApiProperty({ nullable: true }) agreementVersionRef!: string | null;
  @ApiProperty() requiresBusinessProfile!: boolean;
  @ApiProperty({ nullable: true }) depositRequiredVnd!: string | null;
  @ApiProperty({ nullable: true }) creditLimitVnd!: string | null;
}
export class PlanCatalogDto {
  @ApiProperty({ type: [PlanViewDto] }) plans!: PlanViewDto[];
  @ApiProperty() signingConfigured!: boolean;
  @ApiProperty() mockPaymentsEnabled!: boolean;
  @ApiProperty() warehouseSelectionEnabled!: boolean;
}
export class SigningStateDto extends CommercialIdDto {
  @ApiProperty() contractId!: string;
  @ApiProperty({
    enum: [
      'PREPARING',
      'IN_PROGRESS',
      'COMPLETED',
      'DECLINED',
      'EXPIRED',
      'CANCELLED',
      'UNKNOWN',
      'FAILED',
    ],
  })
  status!: string;
  @ApiProperty({ nullable: true }) errorCode!: string | null;
  @ApiProperty({ nullable: true, format: 'date-time' }) completedAt!:
    | string
    | null;
  @ApiProperty() hasEvidence!: boolean;
  @ApiProperty({ required: false }) canSignAsOrcaAdmin?: boolean;
  @ApiProperty({ required: false }) canRestartSigning?: boolean;
}
export class RegisteredBusinessProfileDto {
  @ApiProperty() legalName!: string;
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty({ nullable: true }) registrationNumber!: string | null;
}

export class ContractsResponseDto extends ServiceStateDto {
  @ApiProperty({ nullable: true }) currentContractId!: string | null;
  @ApiProperty({ type: [ContractViewDto] }) contracts!: ContractViewDto[];
  @ApiProperty({ type: [SigningStateDto] }) signingRequests!: SigningStateDto[];
  @ApiProperty({ type: RegisteredBusinessProfileDto, required: false })
  registeredBusinessProfile?: RegisteredBusinessProfileDto;
}
export class InvoiceObligationDto extends CommercialIdDto {
  @ApiProperty() purpose!: string;
  @ApiProperty() amountDueVnd!: string;
  @ApiProperty() paidVnd!: string;
  @ApiProperty() status!: string;
}
export class InvoiceViewDto extends CommercialIdDto {
  @ApiProperty() contractId!: string;
  @ApiProperty() invoiceNo!: string;
  @ApiProperty() documentType!: string;
  @ApiProperty() documentStatus!: string;
  @ApiProperty({ enum: ['UNPAID', 'PARTIAL', 'PAID', 'EXPIRED'] })
  paymentStatus!: string;
  @ApiProperty() totalVnd!: string;
  @ApiProperty() paidVnd!: string;
  @ApiProperty({ format: 'date' }) dueOn!: string;
  @ApiProperty({ type: [InvoiceObligationDto] })
  obligations!: InvoiceObligationDto[];
}
export class InvoicesResponseDto {
  @ApiProperty({ type: [InvoiceViewDto] }) invoices!: InvoiceViewDto[];
}
export class TariffChoiceDto extends CommercialIdDto {
  @ApiProperty() code!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty({ format: 'date-time' }) effectiveFrom!: string;
  @ApiProperty({ nullable: true, format: 'date-time' }) effectiveTo!:
    | string
    | null;
}
class PublishedAgreementDetailsDto {
  @ApiProperty() versionRef!: string;
  @ApiProperty() serviceTariffVersionId!: string;
  @ApiProperty() freightTariffVersionId!: string;
  @ApiProperty() depositRequiredVnd!: string;
  @ApiProperty() creditLimitVnd!: string;
  @ApiProperty() claimCapVnd!: string;
  @ApiProperty() signerRole!: string;
  @ApiProperty() templateId!: string;
  @ApiProperty() compositionMode!: string;
}
export class PlanChoiceDto extends SellerResourceDto {
  @ApiProperty({ type: String, nullable: true })
  publishedAgreementVersionRef!: string | null;
  @ApiProperty({ type: String, nullable: true })
  availableAgreementVersionRef!: string | null;
  @ApiProperty({ type: Number, nullable: true })
  supersededByPlanVersionNo!: number | null;
  @ApiProperty({ type: PublishedAgreementDetailsDto, nullable: true })
  publishedAgreement!: PublishedAgreementDetailsDto | null;
  @ApiProperty() code!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty() monthlyFeeVnd!: string;
  @ApiProperty() warehouseAllowance!: number;
  @ApiProperty() salesOrderAllowance!: number;
  @ApiProperty() storageAllowanceM3!: string;
  @ApiProperty({ type: [String] }) includedServices!: string[];
  @ApiPropertyOptional({ type: [PlanServiceSelectionDto] })
  includedServiceSelections?: PlanServiceSelectionDto[];
  @ApiProperty({ format: 'date-time' }) effectiveFrom!: string;
  @ApiProperty({ format: 'date-time', nullable: true }) effectiveTo!:
    | string
    | null;
}
class AgreementServiceRateDto {
  @ApiProperty() feeType!: string;
  @ApiProperty() unit!: string;
  @ApiProperty() lowerBound!: string;
  @ApiProperty({ type: String, nullable: true }) upperBound!: string | null;
  @ApiProperty() unitPriceVnd!: string;
}
class AgreementFreightRateDto {
  @ApiProperty() direction!: string;
  @ApiProperty() laneCode!: string;
  @ApiProperty() minWeightG!: number;
  @ApiProperty({ type: Number, nullable: true }) maxWeightG!: number | null;
  @ApiProperty() basePriceVnd!: string;
  @ApiProperty() stepWeightG!: number;
  @ApiProperty() stepPriceVnd!: string;
}
class AgreementServiceRatesDto {
  @ApiProperty() code!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty({ type: [AgreementServiceRateDto] })
  lines!: AgreementServiceRateDto[];
}
class AgreementFreightRatesDto {
  @ApiProperty() code!: string;
  @ApiProperty() versionNo!: number;
  @ApiProperty({ type: [AgreementFreightRateDto] })
  lines!: AgreementFreightRateDto[];
}
export class AgreementRatesDto {
  @ApiProperty({ type: AgreementServiceRatesDto })
  service!: AgreementServiceRatesDto;
  @ApiProperty({ type: AgreementFreightRatesDto })
  freight!: AgreementFreightRatesDto;
}
export class PublishedTermsDto {
  @ApiProperty({ type: [PlanServiceSelectionDto] })
  includedServiceOptions!: PlanServiceSelectionDto[];
  @ApiProperty({ type: [PlanChoiceDto] }) plans!: PlanChoiceDto[];
  @ApiProperty({ type: [TariffChoiceDto] }) serviceTariffs!: TariffChoiceDto[];
  @ApiProperty({ type: [TariffChoiceDto] }) freightTariffs!: TariffChoiceDto[];
}
export class QuotaUsageDto {
  @ApiProperty({ format: 'date' }) periodFrom!: string;
  @ApiProperty({ format: 'date' }) periodToExclusive!: string;
  @ApiProperty({
    description: 'Observed created SALES count; not a billing effect.',
  })
  salesOrdersCreated!: number;
  @ApiProperty() occupiedWarehouses!: number;
  @ApiProperty() knownStockVolumeM3!: string;
  @ApiProperty() storageUsageComplete!: boolean;
}
export class QuotaChangeDto extends PlanChangeStateDto {
  @ApiProperty() planVersionId!: string;
  @ApiPropertyOptional({ type: [String], nullable: true })
  selectedWarehouseIds?: string[] | null;
}
export class QuotasResponseDto {
  @ApiProperty() tenantId!: string;
  @ApiProperty() serviceStatus!: string;
  @ApiProperty({ type: EffectivePlanDto, nullable: true })
  plan!: EffectivePlanDto | null;
  @ApiProperty({ type: QuotaUsageDto, nullable: true })
  usage!: QuotaUsageDto | null;
  @ApiProperty({ type: [QuotaChangeDto] }) changes!: QuotaChangeDto[];
  @ApiPropertyOptional({
    type: [SelectedWarehouseDto],
    nullable: true,
    description:
      'Effective active ORCA ASN destination warehouses, or null for legacy/Enterprise. Omitted for Accountant.',
  })
  selectedWarehouses?: SelectedWarehouseDto[] | null;
}
