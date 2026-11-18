import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import {
  SellerNotificationClaimViewDto,
  SellerNotificationEdgeService,
  SellerNotificationFamilyDto,
} from '@orca/fanout';
import { PublicRoute } from '@orca/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class EdgePollDto extends SellerNotificationFamilyDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cursor?: string;
}

class EdgeClaimDto {
  @ApiProperty({ maxLength: 1024 })
  @IsString()
  @MaxLength(1024)
  ticket!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  claimRef!: string;
}

class EdgeOutcomeDto extends EdgeClaimDto {
  @ApiProperty({ enum: ['DELIVERED', 'FAILED', 'UNKNOWN'] })
  @IsIn(['DELIVERED', 'FAILED', 'UNKNOWN'])
  status!: 'DELIVERED' | 'FAILED' | 'UNKNOWN';
}

class EdgeTicketDto {
  @ApiProperty({
    description: 'Short-lived proof for one notification delivery.',
  })
  ticket!: string;
}

class EdgePollViewDto {
  @ApiProperty({ type: [EdgeTicketDto] }) items!: EdgeTicketDto[];
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) nextCursor!:
    | string
    | null;
  @ApiProperty() deferredSellers!: number;
}

class EdgeClaimViewDto {
  @ApiProperty() shouldSend!: boolean;
  @ApiPropertyOptional({ type: SellerNotificationClaimViewDto })
  notice?: SellerNotificationClaimViewDto;
  @ApiPropertyOptional({ type: String, format: 'byte', nullable: true })
  documentBase64?: string | null;
}

class EdgeOutcomeViewDto {
  @ApiProperty({ enum: ['DELIVERED', 'FAILED', 'UNKNOWN'] }) status!: string;
}

function key(authorization: string | undefined): string | undefined {
  return authorization?.startsWith('Bearer ')
    ? authorization.slice(7)
    : undefined;
}

@Controller('v1/seller-notification-edge')
@ApiTags('seller-edge-notifications')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Dedicated notification integration key required')
export class SellerNotificationEdgeController {
  constructor(private readonly edge: SellerNotificationEdgeService) {}

  @Post('poll')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @PublicRoute()
  @ApiOperation({
    summary:
      'Discover and return bounded notification tickets for the configured integration',
  })
  @ApiOkEnvelope(EdgePollViewDto)
  poll(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: EdgePollDto,
  ) {
    return this.edge.poll(key(authorization), input.family, input.cursor);
  }

  @Post('claim')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @PublicRoute()
  @ApiOperation({
    summary:
      'Claim exactly one signed notification ticket and return its scoped delivery materials once',
  })
  @ApiErrorEnvelope(404, 'Notification is unavailable in its authorized scope')
  @ApiOkEnvelope(EdgeClaimViewDto)
  claim(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: EdgeClaimDto,
  ) {
    return this.edge.claim(key(authorization), input.ticket, input.claimRef);
  }

  @Post('outcome')
  @HttpCode(200)
  @PublicRoute()
  @ApiOperation({
    summary: 'Record SMTP outcome for this exact ticket and claim reference',
  })
  @ApiErrorEnvelope(409, 'Conflicting delivery claim or outcome')
  @ApiOkEnvelope(EdgeOutcomeViewDto)
  outcome(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: EdgeOutcomeDto,
  ) {
    return this.edge.outcome(
      key(authorization),
      input.ticket,
      input.claimRef,
      input.status,
    );
  }
}
