import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiProperty, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '@orca/db';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';
import { IsUUID } from 'class-validator';

class PackedConfirmationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  reviewRef!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  optionRef!: string;
}

@ApiTags('Seller dispatch review')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER')
@Controller('v1/seller/dispatch-review/orders')
export class PackedDispatchReviewController {
  constructor(
    private readonly db: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  @Get(':orderId')
  @RequireOrcaAction('orders.read')
  async detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
  ) {
    const context = orcaDatabaseContext(actor, 'orders.read');
    const [row] = await this.db.withOrcaActor(
      context,
      (tx) =>
        tx.$queryRaw<
          { review: unknown }[]
        >`SELECT public.orca_seller_dispatch_review(${orderId}::uuid) AS review`,
    );
    if (!row?.review) {
      throw new ApplicationError({
        code: 'ORDERS.NOT_FOUND',
        category: 'NOT_FOUND',
        message: 'Order was not found.',
      });
    }
    return row.review;
  }

  @Post(':orderId/packed-confirm')
  @HttpCode(200)
  @RequireOrcaAction('orders.update')
  async confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('orderId', new ParseUUIDPipe({ version: '4' })) orderId: string,
    @Body() body: PackedConfirmationDto,
  ) {
    const context = orcaDatabaseContext(actor, 'orders.update');
    if (
      actor.serviceStatus === 'SUSPENDED' ||
      actor.serviceStatus === 'CLOSED'
    ) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.ACCOUNT_SUSPENDED',
        message: 'The seller account cannot review dispatch.',
      });
    }
    const [row] = await this.db.withOrcaActor(
      context,
      (tx) =>
        tx.$queryRaw<{ accepted: boolean }[]>`
        SELECT public.orca_confirm_packed_dispatch_review(
          ${orderId}::uuid, ${body.reviewRef}::uuid, ${body.optionRef}::uuid
        ) AS accepted
      `,
    );
    if (row?.accepted !== true) {
      throw new ApplicationError({
        code: 'ORDERS.STALE_VERSION',
        category: 'CONFLICT',
        message: 'Reload the parcel to see the current shipping terms.',
      });
    }
    void this.realtime?.publishWakeup('dispatch_relay').catch(() => undefined);
    return { accepted: true };
  }
}
