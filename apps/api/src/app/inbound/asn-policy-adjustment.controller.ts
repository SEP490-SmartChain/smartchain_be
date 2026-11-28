import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsInt,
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
  ValidateNested,
} from 'class-validator';

import {
  CurrentUser,
  orcaDatabaseContext,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';
import { ReceiptReviewService } from '@orca/inventory';

class ReplacementPolicyDto {
  @IsBoolean() trackLot!: boolean;
  @IsBoolean() trackExpiry!: boolean;
  @IsBoolean() manufactureRequired!: boolean;
  @ValidateIf((_, value: unknown) => value !== null)
  @IsInt()
  @Min(1)
  @Max(36500)
  shelfLifeDays!: number | null;
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  minInboundShelfLifePct!: number;
  @IsInt() @Min(0) @Max(36500) minOutboundDays!: number;
  @IsInt() @Min(0) @Max(36500) nearExpiryDays!: number;
}

class ReceiptLotCorrectionDto {
  @IsUUID() lotId!: string;
  @IsString() @MinLength(1) @MaxLength(120) lotCode!: string;
  @ValidateIf((_, value: unknown) => value !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  manufacturedOn!: string | null;
  @ValidateIf((_, value: unknown) => value !== null)
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  expiresOn!: string | null;
  @IsUUID() evidenceId!: string;
}

class AsnPolicyAdjustmentDto {
  @IsUUID('4') operationKey!: string;
  @IsUUID() productId!: string;
  @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
  @IsString() @MinLength(3) @MaxLength(1000) reason!: string;
  @IsDefined()
  @ValidateNested()
  @Type(() => ReplacementPolicyDto)
  policy!: ReplacementPolicyDto;
  @IsOptional()
  @ValidateNested()
  @Type(() => ReceiptLotCorrectionDto)
  correction?: ReceiptLotCorrectionDto;
}

class VerifyRelabelDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  lotCode!: string;
}

@ApiTags('inbound')
@ApiBearerAuth()
@RequireRoles('WAREHOUSE_MANAGER')
@Controller(
  'v1/warehouses/:warehouseId/asns/:asnId/receiving/policy-adjustments',
)
export class AsnPolicyAdjustmentController {
  constructor(private readonly reviews: ReceiptReviewService) {}

  @Get()
  @RequireOrcaAction('asn_review.read')
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
  ) {
    return this.reviews.listPolicyAdjustments(
      asnId,
      orcaDatabaseContext(actor, 'asn_review.read', { warehouseId }),
    );
  }

  @Post()
  @HttpCode(200)
  @RequireOrcaAction('asn_review.create')
  apply(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: AsnPolicyAdjustmentDto,
  ) {
    return this.reviews.adjustPolicy(
      asnId,
      input,
      orcaDatabaseContext(actor, 'asn_review.create', { warehouseId }),
    );
  }

  @Post(':id/relabel-verification')
  @HttpCode(200)
  @RequireOrcaAction('asn_review.create')
  verifyRelabel(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: VerifyRelabelDto,
  ) {
    return this.reviews.verifyPolicyRelabel(
      asnId,
      id,
      input.lotCode,
      orcaDatabaseContext(actor, 'asn_review.create', { warehouseId }),
    );
  }
}
