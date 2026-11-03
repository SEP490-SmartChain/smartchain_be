import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

import { SepayReconciliationService } from '@orca/billing';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';

class UnmatchedSepayQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
  @ApiPropertyOptional({ description: 'nextCursor from the previous page' })
  @IsOptional()
  @IsDateString()
  before?: string;
}

class MatchSepayTransferDto {
  @ApiProperty({
    description: 'Number of the issued invoice the transfer pays, e.g. ONB-...',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9-]{3,64}$/)
  invoiceNo!: string;
}

@ApiTags('commercial')
@ApiBearerAuth()
@Controller('v1/commercial/sepay/unmatched')
@RequireRoles('ORCA_ACCOUNTANT')
export class SepayUnmatchedController {
  constructor(private readonly reconciliation: SepayReconciliationService) {}

  @Get()
  @RequireOrcaAction('finance.read')
  @ApiOperation({
    summary:
      'UC-127: list verified SePay transfers that were not auto-matched (under/overpaid or no invoice code)',
  })
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: UnmatchedSepayQueryDto,
  ) {
    return this.reconciliation.listUnmatched(actor, query.limit, query.before);
  }

  @Post(':notificationId/match')
  @RequireOrcaAction('finance.create')
  @ApiOperation({
    summary:
      'UC-127: match one unmatched SePay transfer to an issued invoice; posts receipt, allocations and ledger exactly once',
  })
  match(
    @CurrentUser() actor: AuthPrincipal,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
    @Body() body: MatchSepayTransferDto,
  ) {
    return this.reconciliation.match(actor, notificationId, body.invoiceNo);
  }
}
