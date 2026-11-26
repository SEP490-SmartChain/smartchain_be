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
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsISO8601,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import { PublicRoute } from '@orca/iam';
import { AsnReceiptNotificationEdgeService } from '@orca/inventory';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class NoticeCursorDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  id!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true, strictSeparator: true })
  @Matches(/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/)
  createdAt!: string;
}

class PollNoticesDto {
  @ApiPropertyOptional({ type: NoticeCursorDto })
  @ValidateIf((input: PollNoticesDto) => input.cursor !== undefined)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => NoticeCursorDto)
  cursor?: NoticeCursorDto;
}

class ClaimNoticeDto {
  @ApiProperty({ maxLength: 1024 })
  @IsString()
  @MaxLength(1024)
  ticket!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  claimRef!: string;
}

const OUTCOMES = ['DELIVERED', 'FAILED', 'UNKNOWN'] as const;

class NoticeOutcomeDto extends ClaimNoticeDto {
  @ApiProperty({ enum: OUTCOMES })
  @IsIn(OUTCOMES)
  status!: (typeof OUTCOMES)[number];
}

class TicketViewDto {
  @ApiProperty() ticket!: string;
}

class PollViewDto {
  @ApiProperty({ type: [TicketViewDto] }) items!: TicketViewDto[];
  @ApiProperty({ type: NoticeCursorDto, nullable: true })
  nextCursor!: NoticeCursorDto | null;
}

class ReviewedAsnPayloadDto {
  @ApiProperty({ format: 'uuid' }) asnId!: string;
  @ApiProperty() asnCode!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ format: 'uuid' }) reviewId!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty() receivedQty!: number;
  @ApiProperty() acceptedQty!: number;
  @ApiProperty() quarantinedQty!: number;
  @ApiProperty() rejectedQty!: number;
}

class NoticeDeliveryDto {
  @ApiProperty({ format: 'email' }) recipient!: string;
  @ApiProperty({ type: ReviewedAsnPayloadDto })
  payload!: ReviewedAsnPayloadDto;
}

class ClaimViewDto {
  @ApiProperty() shouldSend!: boolean;
  @ApiPropertyOptional({ type: NoticeDeliveryDto })
  notice?: NoticeDeliveryDto;
}

class OutcomeViewDto {
  @ApiProperty({ enum: OUTCOMES }) status!: string;
}

@Controller('v1/asn-notification-edge')
@ApiTags('ASN edge notifications')
@ApiBearerAuth()
@ApiErrorEnvelope(
  401,
  'Dedicated ASN integration credential or ticket required',
)
export class AsnReceiptNotificationEdgeController {
  constructor(private readonly edge: AsnReceiptNotificationEdgeService) {}

  @Post('poll')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @PublicRoute()
  @ApiOperation({ summary: 'Discover a bounded page of pending ASN tickets' })
  @ApiOkEnvelope(PollViewDto)
  poll(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: PollNoticesDto,
  ) {
    return this.edge.poll(authorization, input.cursor);
  }

  @Post('claim')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @PublicRoute()
  @ApiOperation({ summary: 'Claim one reviewed ASN email delivery' })
  @ApiErrorEnvelope(404, 'The notice is unavailable in the ticket scope')
  @ApiOkEnvelope(ClaimViewDto)
  claim(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: ClaimNoticeDto,
  ) {
    return this.edge.claim(authorization, input.ticket, input.claimRef);
  }

  @Post('outcome')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @PublicRoute()
  @ApiOperation({ summary: 'Record the outcome of the exact ASN email claim' })
  @ApiErrorEnvelope(404, 'The notice is unavailable in the ticket scope')
  @ApiErrorEnvelope(409, 'Conflicting delivery claim or outcome')
  @ApiOkEnvelope(OutcomeViewDto)
  outcome(
    @Headers('authorization') authorization: string | undefined,
    @Body() input: NoticeOutcomeDto,
  ) {
    return this.edge.outcome(
      authorization,
      input.ticket,
      input.claimRef,
      input.status,
    );
  }
}
